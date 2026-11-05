// Builds the app for the iOS simulator or a device with xcodebuild, from the Xcode project of
// platforms/ios, App.xcodeproj, into <dist>/build/ios/<target>. A device build is signed with
// --identity and --profile. "uno build ios" runs it through commands/build.js, which passes its
// gutter in UNO_GUTTER.
//
// The project runs the steps that are uno's own as build phases (see xcode.mjs). This script
// runs the first, prepare, itself, so that the rows of the bundle and of the runtime show here,
// and tells xcodebuild to skip it. Xcode compiles and copies the resources; the log of xcodebuild
// is kept in the build folder.
//
// Xcode builds a device app unsigned and this script signs it, with an identity of the keychain or
// of a .p12, and the profile given: Xcode would want the profile installed and the identity in
// the keychains of the user.
//
// Usage: node commands/build/ios.mjs [--target simulator|device]
//                                    [--identity <name> | --identity-p12 <file>] [--profile <file>]
//                                    [--config <file>]
import { createHash } from 'node:crypto'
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
import { p12Password, profilePath, withP12Identity } from '../credentials/apple.mjs'
import { exec as execIn, homePath, prepare, writeXcodeEnv } from './xcode.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/build/ios.mjs [--target simulator|device] [--identity <name> | --identity-p12 <file>] [--profile <file>] [--config <file>]'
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

// Reads a provisioning profile, a plist signed with CMS, and checks that it can sign this app:
// not expired, and with an app id that is the bundle id or a wildcard that covers it. Writes the
// entitlements to sign with into the build directory, with the app id of this app in place of a
// wildcard. Returns { entitlements_path, certificates }, certificates being the SHA-1 of the ones
// it was made with: only an identity of one of them can sign with it. The profile has dates and
// data, which JSON cannot hold, so its keys are read one by one.
async function readProfile(profile_path, bundle_id, build_dir) {
    const profile_plist_path = path.join(build_dir, 'profile.plist')
    const entitlements_path = path.join(build_dir, 'entitlements.plist')
    await exec('security', ['cms', '-D', '-i', profile_path, '-o', profile_plist_path])
    const extract = (key, format) =>
        exec('plutil', ['-extract', key, format, '-o', '-', profile_plist_path])
    const expiration = await extract('ExpirationDate', 'raw')
    const app_id = await extract('Entitlements.application-identifier', 'raw')
    await writeFile(entitlements_path, await extract('Entitlements', 'xml1'))
    // For an array, raw is the number of its items; each certificate is its DER in base64.
    const certificates = new Set()
    const count = Number(await extract('DeveloperCertificates', 'raw'))
    for (let index = 0; index < count; index++) {
        const der = Buffer.from(await extract(`DeveloperCertificates.${index}`, 'raw'), 'base64')
        certificates.add(createHash('sha1').update(der).digest('hex').toUpperCase())
    }
    await rm(profile_plist_path)

    const label = homePath(profile_path)
    if (new Date(expiration) < new Date()) {
        fail(`The provisioning profile ${label} expired on ${expiration}.`)
    }
    const team = app_id.split('.')[0]
    const pattern = app_id.slice(team.length + 1)
    const covers = pattern.endsWith('*')
        ? bundle_id.startsWith(pattern.slice(0, -1))
        : pattern === bundle_id
    if (!covers) {
        fail(`The provisioning profile ${label} is for ${app_id}, not for ${team}.${bundle_id}.`)
    }

    await exec('plutil', [
        '-replace',
        'application-identifier',
        '-string',
        `${team}.${bundle_id}`,
        entitlements_path,
    ])
    return { entitlements_path, certificates }
}

// The SHA-1 of an identity of the keychains given as codesign takes it, by SHA-1 or by name.
async function identityHash(identity) {
    if (/^[0-9A-F]{40}$/i.test(identity)) return identity.toUpperCase()
    const output = await exec('security', ['find-identity', '-v', '-p', 'codesigning'])
    const found = [...output.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"$/gm)].find(
        ([, , name]) => name === identity,
    )
    if (!found) fail(`There is no signing identity ${identity} in the keychain.`)
    return found[1]
}

// Fails when the profile was not made with the certificate of the identity: codesign would sign,
// but the device would not install the app.
function checkProfileHas(profile, hash, identity) {
    if (profile.certificates.has(hash)) return
    const fix = profile.saved
        ? 'Create it again with: uno credentials ios --action profile'
        : 'Pass a --profile that includes it, or leave --profile out to use the one of uno credentials.'
    fail(
        `The provisioning profile ${homePath(profile.path)} does not include the identity ${identity}.\n${fix}`,
    )
}

// Signs a device build, which Xcode builds unsigned: the framework and then the app, which seals
// the framework in, with the identity, the profile embedded and its entitlements.
async function signApp(app_path, options, profile) {
    const framework_path = path.join(app_path, 'Frameworks/uno.framework')
    await cp(profile.path, path.join(app_path, 'embedded.mobileprovision'))
    const sign = async (identity, keychain) => {
        const args = [
            '-f',
            '-s',
            identity,
            ...(keychain ? ['--keychain', keychain] : []),
            '--timestamp=none',
        ]
        await exec('codesign', [...args, framework_path])
        await exec('codesign', [...args, '--entitlements', profile.entitlements_path, app_path])
    }
    // An identity of the keychains of the user, or the one of a .p12 in a keychain of its own.
    if (options['identity-p12']) {
        const p12_path = path.resolve(cwd, options['identity-p12'])
        await withP12Identity(p12_path, p12Password(p12_path), ({ keychain, identity }) => {
            checkProfileHas(profile, identity, path.basename(p12_path))
            return sign(identity, keychain)
        })
    } else {
        await sign(options.identity)
    }
    await rm(profile.entitlements_path)
}

// The profile of a device build: --profile, or else the one uno credentials saved for the app.
// Returns readProfile's result, with its path and whether it is the saved one.
async function deviceProfile(options, bundle_id, build_dir) {
    const saved = !options.profile
    const profile_path = saved ? profilePath(bundle_id) : path.resolve(cwd, options.profile)
    if (!existsSync(profile_path)) {
        fail(
            `There is no provisioning profile for ${bundle_id}. Create it with: uno credentials ios --action profile`,
        )
    }
    return { ...(await readProfile(profile_path, bundle_id, build_dir)), path: profile_path, saved }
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

async function buildApp(uno_config, options) {
    const target_options = TARGETS[options.target]
    const build_dir = path.join(cwd, uno_config.dist, 'build/ios', options.target)
    // Kept between builds, so that Xcode only builds again what changed.
    const derived_dir = path.join(cwd, uno_config.dist, 'build/ios/xcode')
    const info_plist_path = path.join(SOURCES_DIR, 'Info.plist')
    const name = await exec('plutil', ['-extract', 'CFBundleExecutable', 'raw', info_plist_path])
    const app_path = path.join(build_dir, `${name}.app`)
    await mkdir(build_dir, { recursive: true })

    // The profile is checked before compiling, so a wrong one fails right away: --profile, or else
    // the one uno credentials made for the app. The identity of a .p12 is only known once it is
    // in its keychain, so it is checked when signing.
    const profile =
        options.target === 'device'
            ? await deviceProfile(
                  options,
                  await exec('plutil', ['-extract', 'CFBundleIdentifier', 'raw', info_plist_path]),
                  build_dir,
              )
            : undefined
    if (profile && options.identity) {
        checkProfileHas(profile, await identityHash(options.identity), options.identity)
    }

    const label = colorize(`(${CONFIGURATION}, ${target_options.sdk})`, colors.dim)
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
                target_options.destination,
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
                    : ['CODE_SIGNING_ALLOWED=NO']),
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
        const signer = colorize(
            `(${options['identity-p12'] ? path.basename(options['identity-p12']) : options.identity})`,
            colors.dim,
        )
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
    if (options.target === 'device' && !identity) {
        fail(`A device build needs --identity or --identity-p12.\n${USAGE}`)
    }
    if (options.target === 'simulator' && (identity || options.profile)) {
        fail('--identity, --identity-p12 and --profile only apply with --target device.')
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
    // So that the project also builds in Xcode, with the node and uno of this Mac.
    writeXcodeEnv(cwd)
    // The bundle goes first: it is quick and finds the errors in the code before a download.
    await prepare(cwd, uno_config)
    const app_path = await buildApp(uno_config, options)

    console.log(success(path.relative(cwd, app_path)))
    console.log(`\n${success(`Completed in ${Math.round(performance.now() - start)} ms`)}\n`)
}

run(main)
