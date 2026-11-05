// Builds the app for the iOS simulator or a device from platforms/ios, with no Xcode project, into
// <dist>/build/ios/<target>. A device build is signed with --identity and --profile.
// The uno framework comes from the runtime release that matches @uno.build/runtime, cached in ~/.uno/runtime.
// "uno build ios" runs it through commands/build.js, which passes its gutter in UNO_GUTTER.
//
// Usage: node commands/build/ios.mjs [--target simulator|device]
//                                    [--identity <name> | --identity-p12 <file>] [--profile <file>]
//                                    [--config <file>]
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fail, run } from '../../lib/args.js'
import { spinner } from '../../lib/spinner.js'
import { badge, colorize, colors, row, success } from '../../lib/style.js'
import { hermesBytecodePath, loadUnoConfig, resolveBundleArgs } from '../bundle/config.mjs'
import { p12Password, profilePath, withP12Identity } from '../credentials/apple.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/build/ios.mjs [--target simulator|device] [--identity <name> | --identity-p12 <file>] [--profile <file>] [--config <file>]'
const bundleScript = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'bundle',
    'bundler.mjs',
)
const RELEASE_REPOSITORY = 'uno-build/runtime'
const FRAMEWORK_ASSET = 'uno-ios.xcframework.zip'
const SOURCES_DIR = path.join(cwd, 'platforms/ios')
// What changes between the simulator and a device: the SDK, which actool also takes as its
// platform, the slice of uno.xcframework, the platform in Info.plist and the clang target.
const TARGETS = {
    simulator: {
        sdk: 'iphonesimulator',
        slice: 'ios-arm64_x86_64-simulator',
        platform: 'iPhoneSimulator',
        triple: (minimum_os) =>
            `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-ios${minimum_os}-simulator`,
    },
    device: {
        sdk: 'iphoneos',
        slice: 'ios-arm64',
        platform: 'iPhoneOS',
        triple: (minimum_os) => `arm64-apple-ios${minimum_os}`,
    },
}
// The orientations iOS may launch in, the same ones main.mm allows before it applies the config.
const LAUNCH_ORIENTATIONS = {
    any: [
        'UIInterfaceOrientationPortrait',
        'UIInterfaceOrientationLandscapeLeft',
        'UIInterfaceOrientationLandscapeRight',
    ],
    portrait: ['UIInterfaceOrientationPortrait'],
    'portrait-primary': ['UIInterfaceOrientationPortrait'],
    'portrait-secondary': ['UIInterfaceOrientationPortraitUpsideDown'],
    landscape: ['UIInterfaceOrientationLandscapeRight'],
    'landscape-primary': ['UIInterfaceOrientationLandscapeRight'],
    'landscape-secondary': ['UIInterfaceOrientationLandscapeLeft'],
}

// Runs a tool and resolves with its stdout. It does not block, so the spinner of the step keeps
// turning, and its stderr is kept for the error instead of breaking the spinner line.
function exec(command, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) =>
            reject(new Error(`Failed to run ${command}: ${error.message}`)),
        )
        child.on('close', (code) => {
            if (code === 0) return resolve(stdout.trim())
            const output = stderr.trim() ? `\n${stderr.trim()}` : ''
            reject(
                new Error(`${command} ${args.join(' ')} failed with exit code ${code}.${output}`),
            )
        })
    }).catch((error) => fail(error.message))
}

function readRuntimeVersion() {
    const package_json_path = path.join(cwd, 'node_modules/@uno.build/runtime/package.json')
    if (!existsSync(package_json_path)) {
        fail('@uno.build/runtime is not installed. Run `npm install` first.')
    }

    return JSON.parse(readFileSync(package_json_path, 'utf8')).version
}

// A path under the home directory as ~/…, shorter to read.
function homePath(file) {
    const home = homedir()
    return file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file
}

// Downloads the framework of the release into a temporary directory and moves it into the cache at the end,
// so that an interrupted download never leaves a cache that looks complete.
// It prints a row like the ones of the bundles: the runtime badge, then where the framework is.
async function ensureFramework(version) {
    const cache_dir = path.join(homedir(), '.uno/runtime', version, 'ios')
    const framework_path = path.join(cache_dir, 'uno.xcframework')
    const location = (note) => row(colorize(`${homePath(framework_path)}   (${note})`, colors.dim))

    console.log(badge('runtime', 'done', `uno.xcframework ${version}`))
    if (existsSync(framework_path)) {
        console.log(`${location('cached')}\n`)
        return framework_path
    }

    await spinner(`Downloading from ${RELEASE_REPOSITORY}`, downloadFramework, {
        done: location('downloaded'),
    })
    console.log()
    return framework_path

    async function downloadFramework() {
        await mkdir(cache_dir, { recursive: true })
        const download_dir = await mkdtemp(path.join(cache_dir, '.download-'))

        try {
            // gh authenticates against the repository while its releases are not public.
            await exec('gh', [
                'release',
                'download',
                `v${version}`,
                '--repo',
                RELEASE_REPOSITORY,
                '--pattern',
                FRAMEWORK_ASSET,
                '--pattern',
                `${FRAMEWORK_ASSET}.sha256`,
                '--dir',
                download_dir,
            ])

            const zip_path = path.join(download_dir, FRAMEWORK_ASSET)
            const [expected_hash] = (await readFile(`${zip_path}.sha256`, 'utf8')).split(/\s+/)
            const actual_hash = createHash('sha256')
                .update(await readFile(zip_path))
                .digest('hex')
            if (actual_hash !== expected_hash) {
                fail(
                    `${FRAMEWORK_ASSET} does not match its checksum: expected ${expected_hash}, got ${actual_hash}.`,
                )
            }

            const unzip_dir = path.join(download_dir, 'unzip')
            await exec('ditto', ['-x', '-k', zip_path, unzip_dir])
            const unzipped_framework_path = path.join(unzip_dir, 'uno.xcframework')
            if (!existsSync(unzipped_framework_path)) {
                fail(`${FRAMEWORK_ASSET} does not contain uno.xcframework.`)
            }

            await rename(unzipped_framework_path, framework_path)
        } finally {
            await rm(download_dir, { recursive: true, force: true })
        }
    }
}

// The bundler prints its own rows, in the gutter of UNO_GUTTER, and a blank line after them.
function bundleNative(uno_config) {
    const bundle_args = resolveBundleArgs(uno_config, 'native')
    const result = spawnSync(process.execPath, [bundleScript, ...bundle_args], {
        cwd,
        stdio: 'inherit',
    })
    if (result.status !== 0) fail('The native bundle failed.')

    const bundle_path = bundle_args[bundle_args.indexOf('--output') + 1]
    return bundle_args[bundle_args.indexOf('--hermes') + 1] === 'true'
        ? hermesBytecodePath(bundle_path)
        : bundle_path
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

// Signs the framework and then the app, which seals the framework in. The simulator runs apps
// signed ad hoc; a device needs the identity, the profile embedded and its entitlements.
async function signApp(app_path, options, profile) {
    const framework_path = path.join(app_path, 'Frameworks/uno.framework')
    if (options.target === 'simulator') {
        await exec('codesign', ['-s', '-', framework_path])
        await exec('codesign', ['-s', '-', app_path])
        return
    }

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

async function buildApp(uno_config, options, framework_path, bundle_path) {
    const target_options = TARGETS[options.target]
    const build_dir = path.join(cwd, uno_config.dist, 'build/ios', options.target)
    const info_plist_path = path.join(SOURCES_DIR, 'Info.plist')
    const name = await exec('plutil', ['-extract', 'CFBundleExecutable', 'raw', info_plist_path])
    const minimum_os = await exec('plutil', [
        '-extract',
        'MinimumOSVersion',
        'raw',
        info_plist_path,
    ])
    const app_path = path.join(build_dir, `${name}.app`)
    const object_path = path.join(build_dir, 'main.o')
    const sdk_framework_dir = path.join(framework_path, target_options.slice)
    const target = target_options.triple(minimum_os)
    // iOS lays out the launch screen before any code runs, so the orientations it may launch in go in Info.plist.
    const orientations = LAUNCH_ORIENTATIONS[uno_config.orientation ?? 'any']
    if (!orientations) {
        fail(
            `\`uno.config.json\` must define \`orientation\` as one of: ${Object.keys(LAUNCH_ORIENTATIONS).join(', ')}.`,
        )
    }

    // Starts from an empty app, so that nothing of an earlier build stays in it.
    await rm(app_path, { recursive: true, force: true })
    await mkdir(app_path, { recursive: true })
    await cp(info_plist_path, path.join(app_path, 'Info.plist'))
    await exec('plutil', [
        '-replace',
        'CFBundleSupportedPlatforms',
        '-json',
        JSON.stringify([target_options.platform]),
        path.join(app_path, 'Info.plist'),
    ])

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

    await spinner(`Compiling main.mm ${colorize(`(${target})`, colors.dim)}`, async () => {
        // Compiles and links apart, because dsymutil reads the debug info from the object file.
        await exec('xcrun', [
            '--sdk',
            target_options.sdk,
            'clang',
            '-fobjc-arc',
            '-std=gnu++20',
            '-Os',
            '-g',
            '-target',
            target,
            '-F',
            sdk_framework_dir,
            '-c',
            path.join(SOURCES_DIR, 'main.mm'),
            '-o',
            object_path,
        ])
        await exec('xcrun', [
            '--sdk',
            target_options.sdk,
            'clang',
            '-Os',
            '-target',
            target,
            '-Wl,-dead_strip',
            object_path,
            '-lc++',
            '-lobjc',
            '-framework',
            'Foundation',
            '-framework',
            'CoreGraphics',
            '-framework',
            'UIKit',
            '-framework',
            'QuartzCore',
            '-F',
            sdk_framework_dir,
            '-framework',
            'uno',
            '-Wl,-rpath,@executable_path/Frameworks',
            '-o',
            path.join(app_path, name),
        ])

        // The runtime is a dynamic framework that the app embeds, with its dSYM, when the release has one, next to the one of the app.
        await cp(
            path.join(sdk_framework_dir, 'uno.framework'),
            path.join(app_path, 'Frameworks/uno.framework'),
            { recursive: true },
        )
        const framework_dsym_path = path.join(sdk_framework_dir, 'dSYMs/uno.framework.dSYM')
        await rm(path.join(build_dir, 'uno.framework.dSYM'), { recursive: true, force: true })
        if (existsSync(framework_dsym_path)) {
            await cp(framework_dsym_path, path.join(build_dir, 'uno.framework.dSYM'), {
                recursive: true,
            })
        }
    })

    // The resources the runtime reads from the bundle.
    await spinner('Copying resources', async () => {
        // The runtime reads it as uno.config.json, whatever the name of the file given with --config.
        await cp(path.resolve(cwd, options.config), path.join(app_path, 'uno.config.json'))
        // A project without its assets folder yet builds without one.
        const assets_path =
            typeof uno_config.assets === 'string' && uno_config.assets.length > 0
                ? path.join(cwd, uno_config.assets)
                : undefined
        if (assets_path && existsSync(assets_path)) {
            await cp(assets_path, path.join(app_path, 'assets'), {
                recursive: true,
            })
        }
        await mkdir(path.dirname(path.join(app_path, bundle_path)), { recursive: true })
        await cp(path.join(cwd, bundle_path), path.join(app_path, bundle_path))

        await exec('plutil', [
            '-replace',
            'UISupportedInterfaceOrientations',
            '-json',
            JSON.stringify(orientations),
            path.join(app_path, 'Info.plist'),
        ])
        await exec('xcrun', [
            'ibtool',
            '--compile',
            path.join(app_path, 'LaunchScreen.storyboardc'),
            path.join(SOURCES_DIR, 'LaunchScreen.storyboard'),
        ])
        // actool compiles the images the launch screen shows, such as LaunchScreenLogo, which UIKit finds by name in Assets.car.
        // It also makes every icon size from the 1024 one and writes the keys that point to them into a partial Info.plist.
        const icon_plist_path = path.join(build_dir, 'Assets.plist')
        await exec('xcrun', [
            'actool',
            path.join(SOURCES_DIR, 'Assets.xcassets'),
            '--compile',
            app_path,
            '--platform',
            target_options.sdk,
            '--minimum-deployment-target',
            minimum_os,
            '--target-device',
            'iphone',
            '--target-device',
            'ipad',
            '--app-icon',
            'AppIcon',
            '--output-partial-info-plist',
            icon_plist_path,
        ])
        await exec('/usr/libexec/PlistBuddy', [
            '-c',
            `Merge ${icon_plist_path}`,
            path.join(app_path, 'Info.plist'),
        ])
        await rm(icon_plist_path)
    })

    const signer =
        options.target === 'device'
            ? ` ${colorize(`(${options['identity-p12'] ? path.basename(options['identity-p12']) : options.identity})`, colors.dim)}`
            : ''
    await spinner(`Signing${signer}`, async () => {
        // Keeps the debug symbols apart, in the dSYM that symbolicates crash reports, before stripping them from the app.
        const app_dsym_path = path.join(build_dir, `${name}.app.dSYM`)
        await rm(app_dsym_path, { recursive: true, force: true })
        await exec('xcrun', ['dsymutil', path.join(app_path, name), '-o', app_dsym_path])
        await rm(object_path)
        await exec('xcrun', ['strip', '-Sx', path.join(app_path, name)])
        await signApp(app_path, options, profile)
    })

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
    if (!existsSync(SOURCES_DIR)) {
        fail(`iOS sources not found: ${path.relative(cwd, SOURCES_DIR)}`)
    }

    const start = performance.now()
    const uno_config = loadUnoConfig(cwd, options.config)
    // The bundle goes first: it is quick and finds the errors in the code before a download.
    const runtime_version = readRuntimeVersion()
    const bundle_path = bundleNative(uno_config)
    const framework_path = await ensureFramework(runtime_version)
    const app_path = await buildApp(uno_config, options, framework_path, bundle_path)

    console.log(success(path.relative(cwd, app_path)))
    console.log(`\n${success(`Completed in ${Math.round(performance.now() - start)} ms`)}\n`)
}

run(main)
