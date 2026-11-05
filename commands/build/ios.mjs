// Builds the app for the iOS simulator or a device with xcodebuild, from the Xcode project of
// platforms/ios, App.xcodeproj, into <dist>/build/ios/<target>. "uno build ios" and "uno run ios"
// run it, and pass their gutter in UNO_GUTTER.
//
// The project runs the steps that are uno's own as build phases (see xcode.mjs). This script
// runs the first, prepare, itself, so that the rows of the bundle and of the runtime show here,
// and tells xcodebuild to skip it. Xcode compiles and copies the resources; the log of xcodebuild
// is kept in the build folder.
//
// A device build is signed in one of two ways:
//   --team       Xcode signs, with the account of the team in Xcode → Settings → Accounts, which
//                may be a free one. It creates what it needs, and registers the device of
//                --device. For uno run on a device.
//   --identity   Xcode builds unsigned, and sign.mjs signs with the identity, of the keychain or of
//                a .p12 with --identity-p12, and the profile of --profile or of uno credentials.
//                For CI, where the identity is not in the keychains of the user.
//
// Usage: node commands/build/ios.mjs [--target simulator|device]
//                                    [--team <id> [--device <udid>]
//                                     | --identity <name> | --identity-p12 <file>] [--profile <file>]
//                                    [--config <file>]
import { existsSync } from 'node:fs'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { fail, run } from '../../lib/args.js'
import { spinner } from '../../lib/spinner.js'
import { colorize, colors, success } from '../../lib/style.js'
import { loadUnoConfig } from '../bundle/config.mjs'
import { signApp, signerName, signingProfile } from './sign.mjs'
import { exec as execIn, prepare, writeXcodeEnv } from './xcode.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/build/ios.mjs [--target simulator|device] [--team <id> [--device <udid>] | --identity <name> | --identity-p12 <file>] [--profile <file>] [--config <file>]'
// Tools run in the project root.
const exec = (command, args) => execIn(command, args, { cwd })
const SOURCES_DIR = path.join(cwd, 'platforms/ios')
const infoPlist = (key) =>
    exec('plutil', ['-extract', key, 'raw', path.join(SOURCES_DIR, 'Info.plist')])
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

// Runs xcodebuild with its output in log_path. When it fails, the error says what Xcode said,
// its lines with "error:", and where the whole log is.
function xcodebuild(args, log_path) {
    return new Promise((resolve) => {
        const child = spawn('xcodebuild', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
        let output = ''
        child.stdout.on('data', (data) => (output += data))
        child.stderr.on('data', (data) => (output += data))
        child.on('error', (error) => fail(`Failed to run xcodebuild: ${error.message}`))
        child.on('close', async (code) => {
            await writeFile(log_path, output)
            if (code === 0) return resolve()
            const errors = [
                ...new Set(output.split('\n').filter((line) => /\berror:/.test(line))),
            ].map((line) => line.trim())
            fail(
                `xcodebuild failed with exit code ${code}.\n${errors.slice(0, 10).join('\n')}\nThe whole log is in ${path.relative(cwd, log_path)}.`,
            )
        })
    })
}

// The build settings and options of xcodebuild for the signing: Xcode signs for the simulator, ad
// hoc, and for a device with --team, with the account of the team in Xcode, which may create the
// certificate and the profile and register the device of --device. With --identity or
// --identity-p12 the app is built unsigned, for sign.mjs.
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

async function buildApp(uno_config, options, build_dir, profile) {
    const target_options = TARGETS[options.target]
    // Kept between builds, so that Xcode only builds again what changed.
    const derived_dir = path.join(cwd, uno_config.dist, 'build/ios/xcode')
    const name = await infoPlist('CFBundleExecutable')
    const app_path = path.join(build_dir, `${name}.app`)

    const details = [
        CONFIGURATION,
        target_options.sdk,
        ...(options.team ? [`team ${options.team}`] : []),
    ]
    const label = colorize(`(${details.join(', ')})`, colors.dim)
    await spinner(`Compiling with Xcode ${label}`, () =>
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
            path.join(build_dir, 'xcodebuild.log'),
        ),
    )

    // The app goes out of the folder of Xcode, with the dSYMs that symbolicate crash reports: the
    // one of the app, which Xcode makes, and the one of the framework, when the release has one.
    const products_dir = path.join(
        derived_dir,
        'Build/Products',
        `${CONFIGURATION}-${target_options.sdk}`,
    )
    const dsyms = [
        [path.join(products_dir, `${name}.app.dSYM`), `${name}.app.dSYM`],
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
    for (const file of [`${name}.app`, ...dsyms.map(([, file]) => file)]) {
        await rm(path.join(build_dir, file), { recursive: true, force: true })
    }
    await cp(path.join(products_dir, `${name}.app`), app_path, { recursive: true })
    for (const [from, file] of dsyms) {
        if (existsSync(from)) await cp(from, path.join(build_dir, file), { recursive: true })
    }

    if (profile) {
        const signer = colorize(`(${signerName(options)})`, colors.dim)
        await spinner(`Signing ${signer}`, () => signApp(app_path, options, profile))
    }
    return app_path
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
            },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
    if (!(options.target in TARGETS)) {
        fail(`Invalid target: ${options.target} (options: ${Object.keys(TARGETS).join(', ')})`)
    }
    if (options.identity && options['identity-p12']) {
        fail('Pass --identity or --identity-p12, not both.')
    }
    const identity = options.identity || options['identity-p12']
    if (options.target === 'device' && !identity && !options.team) {
        fail(`A device build needs --team, or --identity or --identity-p12.\n${USAGE}`)
    }
    if (options.team && (identity || options.profile)) {
        fail(
            'Pass --team, for Xcode to sign, or --identity, --identity-p12 and --profile, not both.',
        )
    }
    if (options.device && !options.team) {
        fail('--device only applies with --team: Xcode registers it in the team.')
    }
    if (
        options.target === 'simulator' &&
        (identity || options.profile || options.team || options.device)
    ) {
        fail(
            '--team, --device, --identity, --identity-p12 and --profile only apply with --target device.',
        )
    }
    return options
}

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') {
        fail('Building for iOS requires macOS with Xcode.')
    }
    if (!existsSync(PROJECT_PATH)) {
        fail(`The Xcode project was not found: ${path.relative(cwd, PROJECT_PATH)}`)
    }

    const start = performance.now()
    const uno_config = loadUnoConfig(cwd, options.config)
    const build_dir = path.join(cwd, uno_config.dist, 'build/ios', options.target)
    await mkdir(build_dir, { recursive: true })
    // Before the bundle, so that a wrong or missing profile fails right away.
    const profile =
        options.target === 'device' && !options.team
            ? await signingProfile(options, await infoPlist('CFBundleIdentifier'), build_dir)
            : undefined
    // So that the project also builds in Xcode, with the node and uno of this Mac.
    writeXcodeEnv(cwd)
    // The bundle goes first: it is quick and finds the errors in the code before a download.
    await prepare(cwd, uno_config)
    const app_path = await buildApp(uno_config, options, build_dir, profile)

    console.log(success(path.relative(cwd, app_path)))
    console.log(`\n${success(`Completed in ${Math.round(performance.now() - start)} ms`)}\n`)
}

run(main)
