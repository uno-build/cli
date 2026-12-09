// The steps of an iOS build that are uno's own, as the build phases of the Xcode project of the
// template, platforms/ios/App.xcodeproj, which runs them through platforms/ios/uno.sh. Xcode
// compiles main.mm, the launch screen and the assets, and signs; these phases do the rest:
//
//   prepare    Before compiling: bundles the code and links platforms/ios/uno.xcframework to the
//              runtime of @uno.build/runtime, which the project compiles and links with.
//   resources  After the resources of Xcode: copies the config, the assets and the bundle into the
//              app, writes the version and the build number of uno.config.json and the launch orientations into its
//              Info.plist, and embeds uno.framework, signed with the identity Xcode signs the app
//              with.
//
// The project does not refer to uno.xcframework as a framework of Xcode, which fails to plan the
// build when it is not there yet, before prepare links it: it finds uno.framework in the slice of
// UNO_FRAMEWORK_SLICE, a build setting for each SDK, and this phase embeds it, as CocoaPods does.
//
// Xcode gives the phases its build settings as variables of their environment: SRCROOT, the
// folder of the project, and where the app goes. Three are uno's own, which xcodebuild can set:
// UNO_CONFIG names another config than uno.config.json, as --config does, UNO_BUILD_NUMBER another
// build number, as --build-number does, and UNO_SKIP_PREPARE=YES skips prepare. "uno build --platform ios" (build/ios/build.mjs) runs prepare itself, with its steps as its
// own events, before it runs xcodebuild, and imports it from here.
//
// As a build phase it prints for Xcode, not NDJSON: Xcode shows the lines that start with error:
// and warning: as the issues of the build, and the rest in its log (see xcodeOutput).
//
// Usage: node commands/build/ios/xcode.mjs prepare|resources
import {
    existsSync,
    lstatSync,
    readFileSync,
    readlinkSync,
    realpathSync,
    writeFileSync,
} from 'node:fs'
import { cp, mkdir, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { fail, parseEvent, run, setOutput } from '../../../lib/output.js'
import { buildNumberOf, checkBuildNumber } from '../../../lib/build-number.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import {
    bundleNative,
    ensureRuntime,
    exec,
    homePath,
    nativeBundlePath,
    readRuntimeVersion,
} from '../native.mjs'

// The other iOS steps run their tools with it.
export { exec, homePath }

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

// The path of uno.xcframework of the release given, in the cache of ~/.uno/runtime.
function ensureFramework(version) {
    return ensureRuntime({
        version,
        platform: 'ios',
        asset: FRAMEWORK_ASSET,
        name: 'uno.xcframework',
        label: 'uno.xcframework',
        unzip: (zip_path, dir) => exec('ditto', ['-x', '-k', zip_path, dir], { announce: true }),
    })
}

// iOS lays out the launch screen before any code runs, so the orientations it may launch in go
// in Info.plist.
function launchOrientations(uno_config) {
    const orientations = LAUNCH_ORIENTATIONS[uno_config.orientation ?? 'any']
    if (!orientations) {
        fail(
            `\`uno.config.json\` must define \`orientation\` as one of: ${Object.keys(LAUNCH_ORIENTATIONS).join(', ')}.`,
            { code: 'invalid_config' },
        )
    }
    return orientations
}

// The version of the app, CFBundleShortVersionString, from the version of uno.config.json, which
// is where it is changed. Without one, the app keeps MARKETING_VERSION of the Xcode project. Apple
// takes up to three numbers separated by periods, so a semver with a prerelease or a build, like
// 1.0.0-beta.1, fails instead of reaching the App Store as something else.
function appVersion(uno_config) {
    const { version } = uno_config
    if (version === undefined) return undefined
    if (typeof version !== 'string' || !/^\d+(\.\d+){0,2}$/.test(version)) {
        fail(
            `The \`version\` of uno.config.json must be up to three numbers separated by periods for iOS, like 1.2.3: ${version}`,
            { code: 'invalid_config' },
        )
    }
    return version
}

// The build number of the app, CFBundleVersion, which App Store Connect takes once for each app:
// UNO_BUILD_NUMBER, the build setting of --build-number of uno build, else build of
// uno.config.json (see lib/build-number.js). Without either, the app keeps CURRENT_PROJECT_VERSION
// of the Xcode project.
function appBuildNumber(uno_config) {
    const flag = process.env.UNO_BUILD_NUMBER
    if (flag) {
        const valid = checkBuildNumber(flag)
        if (valid !== true) fail(`UNO_BUILD_NUMBER: ${valid}`, { code: 'invalid_arg' })
    }
    return buildNumberOf(uno_config, flag)
}

// The name of the app under its icon, CFBundleDisplayName, from the title of uno.config.json, which
// is where it is changed. Without one, the app keeps CFBundleName, the name it was created with.
function appName(uno_config) {
    const { title } = uno_config
    if (title === undefined) return undefined
    if (typeof title !== 'string' || title.trim() === '') {
        fail('The `title` of uno.config.json must be a non-empty string.', { code: 'invalid_config' })
    }
    return title
}

// Copies into the app the resources the runtime reads from its bundle, the config, the assets and
// the native bundle, and writes into its Info.plist the title, the version and the build number of
// uno.config.json, the launch orientations, and whether it needs the whole screen on iPad.
async function copyUnoResources(root, { config_path, uno_config, bundle_path, app_path }) {
    const orientations = launchOrientations(uno_config)
    const name = appName(uno_config)
    const version = appVersion(uno_config)
    const build_number = appBuildNumber(uno_config)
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

    if (name) {
        await exec('plutil', [
            '-replace',
            'CFBundleDisplayName',
            '-string',
            name,
            path.join(app_path, 'Info.plist'),
        ])
    }
    if (version) {
        await exec('plutil', [
            '-replace',
            'CFBundleShortVersionString',
            '-string',
            version,
            path.join(app_path, 'Info.plist'),
        ])
    }
    if (build_number !== undefined) {
        await exec('plutil', [
            '-replace',
            'CFBundleVersion',
            '-string',
            String(build_number),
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
        fail(`${link_path} is not a link: uno links it to the runtime, so remove it.`, {
            code: 'failed',
        })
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
// not in the cache, with the steps of both. It checks the name and the version of uno.config.json
// first, which the resources phase writes, so that a wrong one fails before Xcode.
export async function prepare(root, uno_config) {
    appName(uno_config)
    appVersion(uno_config)
    await bundleNative(root, uno_config)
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
            fail(`There is no ${bundle_path}: the prepare phase makes it before this one.`, {
                code: 'failed',
            })
        }
        const app_path = path.join(env('TARGET_BUILD_DIR'), env('WRAPPER_NAME'))
        await copyUnoResources(root, { config_path, uno_config, bundle_path, app_path })
        await embedFramework(app_path)
    },
}

// The events of a phase as Xcode reads them, on stdout: an error and a warn are an issue of the
// build, with error: and warning:, and the steps, the output of tools and the notes go to its log.
function xcodeLine(event) {
    switch (event.type) {
        case 'error': {
            const errors = (event.errors ?? [])
                .slice(1)
                .map(({ text, file, line, column }) =>
                    file ? `${file}:${line}:${column}: error: ${text}` : `error: ${text}`,
                )
            const hint = event.hint ? ` ${event.hint}` : ''
            return [`error: ${event.message}${hint}`, ...errors, event.output].filter(Boolean)
        }
        case 'warn':
            return [`warning: ${event.text}`]
        case 'step':
            return event.status === 'start' ? [] : [`${event.title}: ${event.status}`]
        case 'output':
        case 'info':
            return [event.text]
        default:
            return []
    }
}

function xcodeOutput() {
    return new Writable({
        write(chunk, _encoding, done) {
            for (const line of String(chunk).split('\n').filter(Boolean)) {
                const event = parseEvent(line)
                for (const text of event ? xcodeLine(event) : [line]) {
                    process.stdout.write(`${text}\n`)
                }
            }
            done()
        },
    })
}

async function main() {
    const phase = PHASES[process.argv[2]]
    if (!phase) {
        fail(`Usage: node commands/build/ios/xcode.mjs ${Object.keys(PHASES).join('|')}`, {
            code: 'usage',
            exitCode: 2,
        })
    }
    // platforms/ios is two folders below the root of the project.
    const root = path.resolve(env('SRCROOT'), '../..')
    const config_path = process.env.UNO_CONFIG || 'uno.config.json'
    await phase(root, config_path, loadUnoConfig(root, config_path))
}

// Only as a build phase: build/ios/build.mjs and create.js import it.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    setOutput(xcodeOutput())
    run(main)
}
