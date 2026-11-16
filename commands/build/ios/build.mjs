// Builds the app for the iOS simulator or a device with xcodebuild, from the Xcode project of
// platforms/ios, App.xcodeproj, into <dist>/build/ios/<target>. "uno build ios" and "uno run ios"
// run it. Its result is { platform, target, app, dsyms, log }.
//
// With --device, for uno run on a device, the app goes into <dist>/run/ios/device instead: Xcode
// builds it for that device only, with the images of its model, which the App Store does not take.
// So the one of <dist>/build/ios/device is always one to publish.
//
// The project runs the steps that are uno's own as build phases (see xcode.mjs). This script
// runs the first, prepare, itself, so that the steps of the bundle and of the runtime are its own,
// and tells xcodebuild to skip it. Xcode compiles and copies the resources; xcodebuild prints
// nothing: its log is kept in the build folder, and when it fails, the error has its errors.
//
// A device build is signed in one of two ways:
//   --team       Xcode signs, with the account of the team in Xcode → Settings → Accounts, which
//                may be a free one. It creates what it needs, and registers the device of
//                --device. For uno run on a device.
//   --identity   Xcode builds unsigned, and sign.mjs signs with the identity, of the keychain or of
//                a .p12 with --identity-p12, and the profile of --profile or the one kept in
//                ~/.uno/credentials/apple/profiles for the app (see profilePath of lib/apple.js).
//                For CI, where the identity is not in the keychains of the user.
//   --unsigned   Xcode builds unsigned, and nothing signs: for publish/ios/build.mjs, whose app
//                publish/ios/sign.mjs signs for each upload.
//
// Usage: node commands/build/ios/build.mjs [--target simulator|device]
//                                    [--team <id> [--device <udid>]
//                                     | --identity <name> | --identity-p12 <file> | --unsigned]
//                                    [--profile <file>] [--config <file>]
import { existsSync, readdirSync, statSync } from 'node:fs'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { CommandError, fail, run, step } from '../../../lib/output.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { signApp, signerName, signingProfile } from './sign.mjs'
import { exec as execIn, prepare, writeXcodeEnv } from './xcode.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/build/ios/build.mjs [--target simulator|device] [--team <id> [--device <udid>] | --identity <name> | --identity-p12 <file> | --unsigned] [--profile <file>] [--config <file>]'
// Tools run in the project root.
const exec = (command, args) => execIn(command, args, { cwd })
const SOURCES_DIR = path.join(cwd, 'platforms/ios')
const PROJECT_PATH = path.join(SOURCES_DIR, 'App.xcodeproj')
const CONFIGURATION = 'Release'
// What changes between the simulator and a device: the SDK, the destination of xcodebuild and
// the slice of uno.xcframework, which has the dSYM of the framework.
const TARGETS = {
    simulator: {
        sdk: 'iphonesimulator',
        destination: 'generic/platform=iOS Simulator',
        slice: 'ios-arm64_x86_64-simulator',
    },
    device: {
        sdk: 'iphoneos',
        destination: 'generic/platform=iOS',
        slice: 'ios-arm64',
    },
}

// An error line of xcodebuild, as the errors of an event: { text, file, line, column } when it
// says where, like "main.mm:12:5: error: …", or else { text }.
function xcodeError(line) {
    const where = /^(.+?):(\d+):(\d+): (?:fatal )?error: (.*)$/.exec(line)
    if (!where) return { text: line.replace(/^.*?\berror: /, '') }
    const [, file, line_number, column, text] = where
    return {
        text,
        file: path.relative(cwd, file),
        line: Number(line_number),
        column: Number(column),
    }
}

// Runs xcodebuild with its output in log_path. When it fails, the error has what Xcode said, its
// lines with "error:", the first in its message and all of them in errors, and the log.
function xcodebuild(args, log_path) {
    return new Promise((resolve, reject) => {
        const child = spawn('xcodebuild', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
        let output = ''
        child.stdout.on('data', (data) => (output += data))
        child.stderr.on('data', (data) => (output += data))
        child.on('error', (error) =>
            reject(new CommandError(`Failed to run xcodebuild: ${error.message}`)),
        )
        child.on('close', async (code) => {
            await writeFile(log_path, output)
            if (code === 0) return resolve()
            const errors = [
                ...new Set(output.split('\n').filter((line) => /\berror:/.test(line))),
            ].map((line) => xcodeError(line.trim()))
            const first = errors[0]
            const where = first?.file ? `${first.file}:${first.line}:${first.column}: ` : ''
            reject(
                new CommandError(
                    `xcodebuild failed with exit code ${code}${first ? `: ${where}${first.text}` : '.'}`,
                    {
                        code: 'build_failed',
                        errors,
                        log: log_path,
                        hint: `The whole log is in ${path.relative(cwd, log_path)}.`,
                    },
                ),
            )
        })
    })
}

// The build settings and options of xcodebuild for the signing: Xcode signs for the simulator, ad
// hoc, and for a device with --team, with the account of the team in Xcode, which may create the
// certificate and the profile and register the device of --device. With --identity or
// --identity-p12 the app is built unsigned, for sign.mjs, and with --unsigned, for nothing to sign.
function signingArgs(options) {
    if (options.target === 'simulator') return []
    if (!options.team) return ['CODE_SIGNING_ALLOWED=NO']
    return [
        '-allowProvisioningUpdates',
        ...(options.device ? ['-allowProvisioningDeviceRegistration'] : []),
        'CODE_SIGN_STYLE=Automatic',
        `DEVELOPMENT_TEAM=${options.team}`,
    ]
}

// The app Xcode built in its products folder: the newest one, since an app of an earlier name of
// the project stays there. Its name is the one of the project, which Xcode gives the app.
function builtApp(products_dir) {
    const apps = existsSync(products_dir)
        ? readdirSync(products_dir).filter((file) => file.endsWith('.app'))
        : []
    if (apps.length === 0) {
        fail(`Xcode built no app in ${path.relative(cwd, products_dir)}.`, { code: 'build_failed' })
    }
    const modified = (file) => statSync(path.join(products_dir, file)).mtimeMs
    return apps.sort((a, b) => modified(b) - modified(a))[0]
}

// Where the app goes: <dist>/run/ios/device for the device of --device, or else
// <dist>/build/ios/<target>.
function buildDir(uno_config, { target, device }) {
    return device
        ? path.join(cwd, uno_config.dist, 'run/ios/device')
        : path.join(cwd, uno_config.dist, 'build/ios', target)
}

// Resolves to { app, dsyms, log }: the paths of the app, of its dSYMs and of the log of xcodebuild.
async function buildApp(uno_config, options, build_dir) {
    const target_options = TARGETS[options.target]
    const log_path = path.join(build_dir, 'xcodebuild.log')
    // Kept between builds, so that Xcode only builds again what changed.
    const derived_dir = path.join(cwd, uno_config.dist, 'build/ios/xcode')

    const details = [
        CONFIGURATION,
        target_options.sdk,
        ...(options.team ? [`team ${options.team}`] : []),
        ...(options.unsigned ? ['unsigned'] : []),
    ]
    await step(`Compiling with Xcode (${details.join(', ')})`, () =>
        xcodebuild(
            [
                '-project',
                PROJECT_PATH,
                '-scheme',
                'App',
                '-configuration',
                CONFIGURATION,
                '-sdk',
                target_options.sdk,
                '-destination',
                // The device given, so that Xcode registers it in the team.
                options.device ? `id=${options.device}` : target_options.destination,
                '-derivedDataPath',
                derived_dir,
                'build',
                // Prepare ran above, and the resources phase reads the same config.
                'UNO_SKIP_PREPARE=YES',
                `UNO_CONFIG=${path.resolve(cwd, options.config)}`,
                // Strips the debug symbols from the app, after Xcode keeps them in its dSYM.
                'DEPLOYMENT_POSTPROCESSING=YES',
                // The simulator of this Mac runs its own architecture only.
                ...(options.target === 'simulator'
                    ? [`ARCHS=${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`]
                    : []),
                ...signingArgs(options),
            ],
            log_path,
        ),
    )

    // The app goes out of the folder of Xcode, with the dSYMs that symbolicate crash reports: the
    // one of the app, which Xcode makes, and the one of the framework, when the release has one.
    // The build folder keeps only these, so that uno run finds the app in it.
    const products_dir = path.join(
        derived_dir,
        'Build/Products',
        `${CONFIGURATION}-${target_options.sdk}`,
    )
    const app = builtApp(products_dir)
    const app_path = path.join(build_dir, app)
    const dsyms = [
        [path.join(products_dir, `${app}.dSYM`), `${app}.dSYM`],
        [
            path.join(
                SOURCES_DIR,
                'uno.xcframework',
                target_options.slice,
                'dSYMs/uno.framework.dSYM',
            ),
            'uno.framework.dSYM',
        ],
    ]
    for (const file of readdirSync(build_dir)) {
        if (file.endsWith('.app') || file.endsWith('.dSYM')) {
            await rm(path.join(build_dir, file), { recursive: true, force: true })
        }
    }
    await cp(path.join(products_dir, app), app_path, { recursive: true })
    const copied = []
    for (const [from, file] of dsyms) {
        if (!existsSync(from)) continue
        await cp(from, path.join(build_dir, file), { recursive: true })
        copied.push(path.join(build_dir, file))
    }

    // Signed with --identity: the profile is checked for the bundle id the app has, which Xcode
    // wrote into its Info.plist from the project.
    if (options.target === 'device' && !options.team && !options.unsigned) {
        const bundle_id = await exec('plutil', [
            '-extract',
            'CFBundleIdentifier',
            'raw',
            path.join(app_path, 'Info.plist'),
        ])
        const profile = await signingProfile(options, bundle_id, build_dir)
        await step(`Signing (${signerName(options)})`, () => signApp(app_path, options, profile))
    }
    return { app: app_path, dsyms: copied, log: log_path }
}

function usageError(message) {
    fail(message, { code: 'usage', exitCode: 2, hint: USAGE })
}

function parseOptions() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                config: { type: 'string', default: 'uno.config.json' },
                target: { type: 'string', default: 'simulator' },
                identity: { type: 'string' },
                'identity-p12': { type: 'string' },
                profile: { type: 'string' },
                team: { type: 'string' },
                device: { type: 'string' },
                unsigned: { type: 'boolean' },
            },
        }).values
    } catch (error) {
        usageError(error.message)
    }
    if (!(options.target in TARGETS)) {
        fail(`Invalid target: ${options.target} (options: ${Object.keys(TARGETS).join(', ')})`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'target',
            value: options.target,
            options: Object.keys(TARGETS).map((value) => ({ value })),
        })
    }
    if (options.identity && options['identity-p12']) {
        usageError('Pass --identity or --identity-p12, not both.')
    }
    const identity = options.identity || options['identity-p12']
    if (options.target === 'device' && !identity && !options.team && !options.unsigned) {
        usageError('A device build needs --team, or --identity or --identity-p12, or --unsigned.')
    }
    if (options.unsigned && (identity || options.profile || options.team)) {
        usageError(
            '--unsigned builds without signing: pass it without --team, --identity or --profile.',
        )
    }
    if (options.team && (identity || options.profile)) {
        usageError(
            'Pass --team, for Xcode to sign, or --identity, --identity-p12 and --profile, not both.',
        )
    }
    if (options.device && !options.team) {
        usageError('--device only applies with --team: Xcode registers it in the team.')
    }
    if (
        options.target === 'simulator' &&
        (identity || options.profile || options.team || options.device || options.unsigned)
    ) {
        usageError(
            '--team, --device, --identity, --identity-p12, --profile and --unsigned only apply with --target device.',
        )
    }
    return options
}

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') {
        fail('Building for iOS requires macOS with Xcode.', { code: 'unsupported' })
    }
    if (!existsSync(PROJECT_PATH)) {
        fail(`The Xcode project was not found: ${path.relative(cwd, PROJECT_PATH)}`, {
            code: 'no_platform',
        })
    }

    const uno_config = loadUnoConfig(cwd, options.config)
    const build_dir = buildDir(uno_config, options)
    await mkdir(build_dir, { recursive: true })
    // So that the project also builds in Xcode, with the node and uno of this Mac.
    writeXcodeEnv(cwd)
    // The bundle goes first: it is quick and finds the errors in the code before a download.
    await prepare(cwd, uno_config)
    const built = await buildApp(uno_config, options, build_dir)
    return { platform: 'ios', target: options.target, ...built }
}

run(main)
