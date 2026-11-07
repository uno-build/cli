// The steps of an iOS build that are uno's own, as the build phases of the Xcode project of the
// template, platforms/ios/App.xcodeproj, which runs them through platforms/ios/uno.sh. Xcode
// compiles main.mm, the launch screen and the assets, and signs; these phases do the rest:
//
//   prepare    Before compiling: bundles the code and links platforms/ios/uno.xcframework to the
//              runtime of @uno.build/runtime, which the project compiles and links with.
//   resources  After the resources of Xcode: copies the config, the assets and the bundle into the
//              app, writes the version of package.json and the launch orientations into its
//              Info.plist, and embeds uno.framework, signed with the identity Xcode signs the app
//              with.
//
// The project does not refer to uno.xcframework as a framework of Xcode, which fails to plan the
// build when it is not there yet, before prepare links it: it finds uno.framework in the slice of
// UNO_FRAMEWORK_SLICE, a build setting for each SDK, and this phase embeds it, as CocoaPods does.
//
// Xcode gives the phases its build settings as variables of their environment: SRCROOT, the
// folder of the project, and where the app goes. Two are uno's own, which xcodebuild can set:
// UNO_CONFIG names another config than uno.config.json, as --config does, and UNO_SKIP_PREPARE=YES
// skips prepare. "uno build ios" (build/ios/build.mjs) runs prepare itself, with its rows in the
// terminal, before it runs xcodebuild, and imports it from here.
//
// Usage: node commands/build/ios/xcode.mjs prepare|resources
import { createHash } from 'node:crypto'
import {
    existsSync,
    lstatSync,
    readFileSync,
    readlinkSync,
    realpathSync,
    writeFileSync,
} from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fail, run } from '../../../lib/args.js'
import { spinner } from '../../../lib/spinner.js'
import { badge, colorize, colors, row } from '../../../lib/style.js'
import { hermesBytecodePath, loadUnoConfig, resolveBundleArgs } from '../../bundle/config.mjs'

const BUNDLER = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..',
    'bundle',
    'bundler.mjs',
)
const RELEASE_REPOSITORY = 'uno-build/runtime'
const FRAMEWORK_ASSET = 'uno-ios.xcframework.zip'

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
export function exec(command, args, { cwd = process.cwd() } = {}) {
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

// A path under the home directory as ~/…, shorter to read.
export function homePath(file) {
    const home = homedir()
    return file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file
}

function readRuntimeVersion(root) {
    const package_json_path = path.join(root, 'node_modules/@uno.build/runtime/package.json')
    if (!existsSync(package_json_path)) {
        fail('@uno.build/runtime is not installed. Run `npm install` first.')
    }
    return JSON.parse(readFileSync(package_json_path, 'utf8')).version
}

// The path, relative to the root, of the native bundle the app loads: the bytecode with Hermes.
function nativeBundlePath(uno_config) {
    const bundle_args = resolveBundleArgs(uno_config, 'native')
    const bundle_path = bundle_args[bundle_args.indexOf('--output') + 1]
    return bundle_args[bundle_args.indexOf('--hermes') + 1] === 'true'
        ? hermesBytecodePath(bundle_path)
        : bundle_path
}

// The bundler prints its own rows, in the gutter of UNO_GUTTER, and a blank line after them.
// Returns nativeBundlePath.
function bundleNative(root, uno_config) {
    const result = spawnSync(
        process.execPath,
        [BUNDLER, ...resolveBundleArgs(uno_config, 'native')],
        { cwd: root, stdio: 'inherit' },
    )
    if (result.status !== 0) fail('The native bundle failed.')
    return nativeBundlePath(uno_config)
}

// The path of uno.xcframework of the release given, in the cache of ~/.uno/runtime. It downloads
// the framework into a temporary directory and moves it into the cache at the end, so that an
// interrupted download never leaves a cache that looks complete.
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

// iOS lays out the launch screen before any code runs, so the orientations it may launch in go
// in Info.plist.
function launchOrientations(uno_config) {
    const orientations = LAUNCH_ORIENTATIONS[uno_config.orientation ?? 'any']
    if (!orientations) {
        fail(
            `\`uno.config.json\` must define \`orientation\` as one of: ${Object.keys(LAUNCH_ORIENTATIONS).join(', ')}.`,
        )
    }
    return orientations
}

// The version of the app, CFBundleShortVersionString, from the version of the package.json of the
// project, which is where it is changed. Without one, the app keeps MARKETING_VERSION of the Xcode
// project. Apple takes up to three numbers separated by periods, so a semver with a prerelease or a
// build, like 1.0.0-beta.1, fails instead of reaching the App Store as something else.
function appVersion(root) {
    const package_json_path = path.join(root, 'package.json')
    if (!existsSync(package_json_path)) return undefined
    const { version } = JSON.parse(readFileSync(package_json_path, 'utf8'))
    if (version === undefined) return undefined
    if (typeof version !== 'string' || !/^\d+(\.\d+){0,2}$/.test(version)) {
        fail(
            `The \`version\` of package.json must be up to three numbers separated by periods for iOS, like 1.2.3: ${version}`,
        )
    }
    return version
}

// Copies into the app the resources the runtime reads from its bundle, the config, the assets and
// the native bundle, and writes into its Info.plist the version of package.json, the launch
// orientations, and whether it needs the whole screen on iPad.
async function copyUnoResources(root, { config_path, uno_config, bundle_path, app_path }) {
    const orientations = launchOrientations(uno_config)
    const version = appVersion(root)
    // The runtime reads it as uno.config.json, whatever the name of the file given with --config.
    await cp(path.resolve(root, config_path), path.join(app_path, 'uno.config.json'))
    // A project without its assets folder yet builds without one.
    const assets_path =
        typeof uno_config.assets === 'string' && uno_config.assets.length > 0
            ? path.join(root, uno_config.assets)
            : undefined
    await rm(path.join(app_path, 'assets'), { recursive: true, force: true })
    if (assets_path && existsSync(assets_path)) {
        await cp(assets_path, path.join(app_path, 'assets'), { recursive: true })
    }
    await mkdir(path.dirname(path.join(app_path, bundle_path)), { recursive: true })
    await cp(path.join(root, bundle_path), path.join(app_path, bundle_path))

    if (version) {
        await exec('plutil', [
            '-replace',
            'CFBundleShortVersionString',
            '-string',
            version,
            path.join(app_path, 'Info.plist'),
        ])
    }
    await exec('plutil', [
        '-replace',
        'UISupportedInterfaceOrientations',
        '-json',
        JSON.stringify(orientations),
        path.join(app_path, 'Info.plist'),
    ])
    // On iPad an app shares the screen with others only when it takes the four orientations, and
    // the App Store rejects one that takes fewer and does not say it needs the whole screen.
    await exec('plutil', [
        '-replace',
        'UIRequiresFullScreen',
        '-bool',
        orientations.length < 4 ? 'YES' : 'NO',
        path.join(app_path, 'Info.plist'),
    ])
}

// Writes platforms/ios/.xcode.env.local with where node and uno are on this Mac, for
// platforms/ios/uno.sh: Xcode does not run its phases with the PATH of the terminal. It is
// written by uno for each Mac, so it is not committed. Only written when it changes.
export function writeXcodeEnv(root) {
    const env_path = path.join(root, 'platforms/ios/.xcode.env.local')
    const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`
    const cli_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
    const content = [
        '# Written by uno: where node and uno are on this Mac, for the build phases of App.xcodeproj.',
        `export NODE_BINARY=${quote(process.execPath)}`,
        `export UNO_CLI_ROOT=${quote(cli_root)}`,
        '',
    ].join('\n')
    if (existsSync(env_path) && readFileSync(env_path, 'utf8') === content) return
    writeFileSync(env_path, content)
}

function env(name) {
    const value = process.env[name]
    if (!value) fail(`${name} is not set: this script runs as a build phase of Xcode.`)
    return value
}

// Points platforms/ios/uno.xcframework to the framework, unless it already does.
async function linkFramework(root, framework_path) {
    const link_path = path.join(root, 'platforms/ios/uno.xcframework')
    const linked = (() => {
        try {
            return lstatSync(link_path).isSymbolicLink() ? readlinkSync(link_path) : null
        } catch {
            return undefined
        }
    })()
    if (linked === framework_path) return
    if (linked === null) {
        fail(`${link_path} is not a link: uno links it to the runtime, so remove it.`)
    }
    if (linked !== undefined) await rm(link_path)
    await symlink(framework_path, link_path)
}

// Copies uno.framework of the slice of the SDK into the app and signs it, as Xcode would for an
// embedded framework: with the identity of the app, ad hoc ("-") for the simulator.
async function embedFramework(app_path) {
    const framework_path = path.join(
        env('SRCROOT'),
        'uno.xcframework',
        env('UNO_FRAMEWORK_SLICE'),
        'uno.framework',
    )
    const embedded_path = path.join(app_path, 'Frameworks/uno.framework')
    await rm(embedded_path, { recursive: true, force: true })
    await cp(framework_path, embedded_path, { recursive: true })
    await rm(path.join(embedded_path, 'Headers'), { recursive: true, force: true })
    const identity = process.env.EXPANDED_CODE_SIGN_IDENTITY
    if (process.env.CODE_SIGNING_ALLOWED !== 'YES' || !identity) return
    await exec('codesign', [
        '--force',
        '--sign',
        identity,
        ...(process.env.OTHER_CODE_SIGN_FLAGS ? process.env.OTHER_CODE_SIGN_FLAGS.split(' ') : []),
        '--timestamp=none',
        embedded_path,
    ])
}

// Bundles the code and links platforms/ios/uno.xcframework to the runtime, downloaded when it is
// not in the cache. Prints the rows of the bundle and of the runtime. It checks the version of
// package.json first, which the resources phase writes, so that a wrong one fails before Xcode.
export async function prepare(root, uno_config) {
    appVersion(root)
    bundleNative(root, uno_config)
    await linkFramework(root, await ensureFramework(readRuntimeVersion(root)))
}

const PHASES = {
    async prepare(root, config_path, uno_config) {
        if (process.env.UNO_SKIP_PREPARE === 'YES') return
        // When uno.sh found node and uno in the login shell, next time it finds them here.
        writeXcodeEnv(root)
        await prepare(root, uno_config)
    },

    async resources(root, config_path, uno_config) {
        const bundle_path = nativeBundlePath(uno_config)
        if (!existsSync(path.join(root, bundle_path))) {
            fail(`There is no ${bundle_path}: the prepare phase makes it before this one.`)
        }
        const app_path = path.join(env('TARGET_BUILD_DIR'), env('WRAPPER_NAME'))
        await copyUnoResources(root, { config_path, uno_config, bundle_path, app_path })
        await embedFramework(app_path)
    },
}

async function main() {
    const phase = PHASES[process.argv[2]]
    if (!phase) fail(`Usage: node commands/build/ios/xcode.mjs ${Object.keys(PHASES).join('|')}`)
    // platforms/ios is two folders below the root of the project.
    const root = path.resolve(env('SRCROOT'), '../..')
    const config_path = process.env.UNO_CONFIG || 'uno.config.json'
    await phase(root, config_path, loadUnoConfig(root, config_path))
}

// Only as a build phase: build/ios/build.mjs and create.js import it.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(main)
