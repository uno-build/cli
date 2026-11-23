// Builds the app for the iOS simulator or a device with xcodebuild, from the Xcode project of
// platforms/ios, App.xcodeproj, into <dist>/build/ios/<target>, in the configuration of
// --configuration, Release by default or Debug. "uno build ios" and "uno run ios" run it. Its result
// is { platform, target, configuration, distribution, app, ipa, profile, dsyms, log }.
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
// A device build is for the distribution of --distribution: development, the default, ad-hoc,
// app-store or enterprise, which says the profile it is signed with, and goes next to the app as
// <App>.ipa, the app in Payload/ zipped, which installs or uploads as it is. It is signed in one of
// these ways:
//   --team       Xcode signs, with the account of the team in Xcode → Settings → Accounts, which
//                may be a free one. It creates what it needs, and registers the device of
//                --device. For uno run on a device, and development builds only.
//   --identity   Xcode builds unsigned, and sign.mjs signs with the identity of the keychain, or
//   --identity-p12  of a .p12, and the profile that credentials.mjs finds or makes: --profile, the
//   --managed    one kept for the app, or a new one. --managed signs with an identity uno keeps,
//                or makes, instead. What is made takes a key of App Store Connect, of --asc-key,
//                --asc-key-id and --asc-issuer-id, or the one saved (see credentials.mjs).
//   --unsigned   Xcode builds unsigned, and nothing signs: for publish/ios/build.mjs, whose app
//                publish/ios/sign.mjs signs for each upload. No .ipa then.
//
// Usage: node commands/build/ios/build.mjs [--target simulator|device] [--configuration release|debug]
//                                    [--distribution development|ad-hoc|app-store|enterprise]
//                                    [--team <id> [--device <udid>]
//                                     | --identity <name> | --identity-p12 <file> | --managed | --unsigned]
//                                    [--profile <file>] [--asc-key <p8> --asc-key-id <id> --asc-issuer-id <id>]
//                                    [--config <file>]
import { existsSync, readdirSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { CommandError, fail, run, step } from '../../../lib/output.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { DISTRIBUTIONS, projectBundleId } from '../../../lib/apple.js'
import { signingFor } from './credentials.mjs'
import { signApp } from './sign.mjs'
import { exec as execIn, prepare, writeXcodeEnv } from './xcode.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/build/ios/build.mjs [--target simulator|device] [--configuration release|debug] [--distribution development|ad-hoc|app-store|enterprise] [--team <id> [--device <udid>] | --identity <name> | --identity-p12 <file> | --managed | --unsigned] [--profile <file>] [--asc-key <p8> --asc-key-id <id> --asc-issuer-id <id>] [--config <file>]'
// Tools run in the project root.
const exec = (command, args) => execIn(command, args, { cwd })
const SOURCES_DIR = path.join(cwd, 'platforms/ios')
const PROJECT_PATH = path.join(SOURCES_DIR, 'App.xcodeproj')
// The configurations of the project, by the value of --configuration.
const CONFIGURATIONS = { release: 'Release', debug: 'Debug' }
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
// certificate and the profile and register the device of --device. Else the app is built unsigned,
// for sign.mjs, or with --unsigned, for nothing to sign.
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

// The app in Payload/, zipped as an .ipa next to it, which installs on a device or uploads as it is.
async function packIpa(app_path) {
    const ipa_path = app_path.replace(/\.app$/, '.ipa')
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-ipa-'))
    try {
        const payload_dir = path.join(work_dir, 'Payload')
        await mkdir(payload_dir)
        await cp(app_path, path.join(payload_dir, path.basename(app_path)), {
            recursive: true,
            verbatimSymlinks: true,
        })
        await rm(ipa_path, { force: true })
        await exec('ditto', ['-c', '-k', '--norsrc', '--keepParent', payload_dir, ipa_path])
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
    return ipa_path
}

// The bundle id of the project, which Xcode writes into the app: read before the build, so that
// its profile is found, or made, first.
function bundleId() {
    return (
        projectBundleId(cwd) ??
        fail('The Xcode project has no PRODUCT_BUNDLE_IDENTIFIER.', { code: 'build_failed' })
    )
}

// Resolves to { app, ipa, dsyms, log }: the paths of the app, of its .ipa, of its dSYMs and of the
// log of xcodebuild. signing is the { signer, profile } of credentials.mjs, when sign.mjs signs.
async function buildApp(uno_config, options, build_dir, signing) {
    const target_options = TARGETS[options.target]
    const configuration = CONFIGURATIONS[options.configuration]
    const log_path = path.join(build_dir, 'xcodebuild.log')
    // Kept between builds, so that Xcode only builds again what changed.
    const derived_dir = path.join(cwd, uno_config.dist, 'build/ios/xcode')

    const details = [
        configuration,
        target_options.sdk,
        ...(options.target === 'device' && !options.unsigned ? [options.distribution] : []),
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
                configuration,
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
                // Strips the debug symbols from a release app, after Xcode keeps them in its dSYM.
                ...(options.configuration === 'release' ? ['DEPLOYMENT_POSTPROCESSING=YES'] : []),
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
        `${configuration}-${target_options.sdk}`,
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
        if (file.endsWith('.app') || file.endsWith('.dSYM') || file.endsWith('.ipa')) {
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

    if (signing) {
        await step(`Signing (${signing.signer.label}, ${signing.profile.name})`, () =>
            signApp(app_path, signing.signer, signing.profile),
        )
    }
    // A device build to install or upload has its .ipa; the one of uno run, or an unsigned one, not.
    const ipa =
        options.target === 'device' && !options.unsigned && !options.device
            ? await step('Packing the .ipa', () => packIpa(app_path))
            : undefined
    return { app: app_path, ...(ipa ? { ipa } : {}), dsyms: copied, log: log_path }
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
                configuration: { type: 'string', default: 'release' },
                distribution: { type: 'string' },
                identity: { type: 'string' },
                'identity-p12': { type: 'string' },
                profile: { type: 'string' },
                team: { type: 'string' },
                device: { type: 'string' },
                managed: { type: 'boolean' },
                unsigned: { type: 'boolean' },
                'asc-key': { type: 'string' },
                'asc-key-id': { type: 'string' },
                'asc-issuer-id': { type: 'string' },
            },
        }).values
    } catch (error) {
        usageError(error.message)
    }
    const invalid = (name, values) =>
        fail(`Invalid ${name}: ${options[name]} (options: ${values.join(', ')})`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: name,
            value: options[name],
            options: values.map((value) => ({ value })),
        })
    if (!(options.target in TARGETS)) invalid('target', Object.keys(TARGETS))
    if (!(options.configuration in CONFIGURATIONS)) {
        invalid('configuration', Object.keys(CONFIGURATIONS))
    }
    if (options.distribution !== undefined && !(options.distribution in DISTRIBUTIONS)) {
        invalid('distribution', Object.keys(DISTRIBUTIONS))
    }

    const signers = ['team', 'identity', 'identity-p12', 'managed', 'unsigned'].filter(
        (name) => options[name],
    )
    const asc = ['asc-key', 'asc-key-id', 'asc-issuer-id'].filter((name) => options[name])
    if (options.target === 'simulator') {
        const device_only = [...signers, ...asc, 'device', 'profile', 'distribution'].filter(
            (name) => options[name],
        )
        if (device_only.length > 0) {
            usageError(
                `${device_only.map((name) => `--${name}`).join(', ')} only ${device_only.length === 1 ? 'applies' : 'apply'} with --target device.`,
            )
        }
        return options
    }
    if (signers.length === 0) {
        usageError(
            'A device build needs --team, --identity, --identity-p12, --managed or --unsigned.',
        )
    }
    if (signers.length > 1) {
        usageError(`Pass one of ${signers.map((name) => `--${name}`).join(', ')}, not several.`)
    }
    const [signer] = signers
    if (signer === 'unsigned' && (options.profile || options.distribution || asc.length > 0)) {
        usageError(
            '--unsigned builds without signing: pass it without --profile, --distribution or the key of App Store Connect.',
        )
    }
    options.distribution ??= 'development'
    if (signer === 'team') {
        if (options.distribution !== 'development') {
            usageError(
                '--team signs development builds only, with the profile Xcode makes. Sign the others with --identity, --identity-p12 or --managed.',
            )
        }
        if (options.profile || asc.length > 0) {
            usageError(
                '--team signs with what Xcode makes: pass it without --profile or the key of App Store Connect.',
            )
        }
    }
    if (options.device && signer !== 'team') {
        usageError('--device only applies with --team: Xcode registers it in the team.')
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
    // The identity and the profile first, found or made, so that a missing one fails before the
    // build.
    const signs = options.target === 'device' && !options.team && !options.unsigned
    const signing = signs ? await signingFor(options, bundleId(), build_dir) : undefined
    // So that the project also builds in Xcode, with the node and uno of this Mac.
    writeXcodeEnv(cwd)
    // The bundle goes first: it is quick and finds the errors in the code before a download.
    await prepare(cwd, uno_config)
    const built = await buildApp(uno_config, options, build_dir, signing)
    return {
        platform: 'ios',
        target: options.target,
        configuration: options.configuration,
        ...(options.target === 'device' && !options.unsigned
            ? { distribution: options.distribution }
            : {}),
        ...built,
        ...(signing
            ? {
                  profile: {
                      name: signing.profile.name,
                      type: signing.profile.type,
                      path: signing.profile.path,
                  },
              }
            : {}),
    }
}

run(main)
