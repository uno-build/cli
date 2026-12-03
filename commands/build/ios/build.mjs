// Builds the app for the iOS simulator or a device with xcodebuild, from the Xcode project of
// platforms/ios, App.xcodeproj, into a folder of its own of the history of the builds, <dist>/builds/<id>
// (see lib/builds.js), in the configuration of --configuration, Release by default or Debug. "uno build --platform
// ios" and "uno run --platform ios" run it. Its result is { id, platform, target, configuration, distribution,
// signing, ipa | app, profile, dsyms, log }.
//
// The build has the name of the app, <App>, as Xcode names it after the project, and what it is when it is not the
// one of the App Store: -ad-hoc, -app-development or -enterprise, its distribution, -unsigned, or -simulator, and
// -debug for the Debug configuration. Like <App>.ipa, <App>-ad-hoc.ipa or <App>-unsigned.app, so that it says what
// it is out of its folder too. A device build to install or upload is its .ipa, <name>.ipa, without the app next to
// it, which the .ipa has, as Payload/<App>.app, with the name Xcode gives it; an unsigned one, or one for the
// simulator, is its app, <name>.app. Its dSYMs have that name too, <name>.app.dSYM and <name>.uno.dSYM, the one of
// the framework, and stay with it, so that the crashes of any build of the history symbolicate.
//
// With --device, for uno run, the app goes into <dist>/run/ios/device, or <dist>/run/ios/simulator, instead, out of
// the history, replacing the earlier one of its kind: Xcode builds it for that device or simulator only, a device
// build with the images of its model, which the App Store does not take.
//
// The project runs the steps that are uno's own as build phases (see xcode.mjs). This script
// runs the first, prepare, itself, so that the steps of the bundle and of the runtime are its own,
// and tells xcodebuild to skip it. Xcode compiles and copies the resources; xcodebuild prints
// nothing: its log is kept in the build folder, and when it fails, the error has its errors.
//
// A device build is for the distribution of --distribution: development, the default, ad-hoc,
// app-store or enterprise, which says the profile it is signed with, and goes next to the app as
// an .ipa, the app in Payload/ zipped, which installs or uploads as it is. It is signed in one of
// these ways:
//   --team       Xcode signs, with the account of the team in Xcode → Settings → Accounts, which
//                may be a free one for development. It creates what it needs, and registers the
//                device of --device, a development build's only. A development build is built as it is; one for another
//                distribution, which takes a paid team, is archived and exported for it, as
//                Organizer does, which signs it with a distribution certificate and profile.
//   --identity   Xcode builds unsigned, and sign.mjs signs with the identity of the keychain, or
//   --identity-p12  of a .p12, and the profile that credentials.mjs finds: --profile, or the one
//   --managed    kept for the project. --managed signs with a certificate uno keeps instead: the one of
//                --certificate, by its id, or the one the profile includes. Nothing is
//                made: a missing identity or profile fails before the build.
//   --unsigned   Xcode builds unsigned, and nothing signs, to sign it later, for no distribution
//                yet: like publish/ios/build.mjs, whose app publish/ios/sign.mjs signs for each
//                upload. No .ipa then.
//
// Usage: node commands/build/ios/build.mjs [--target device|simulator] [--configuration release|debug]
//                                    [--distribution app-development|ad-hoc|app-store|enterprise]
//                                    [--team <id> [--device <udid>]
//                                     | --identity <name> | --identity-p12 <file> | --managed [--certificate <id>] | --unsigned]
//                                    [--profile <file>]
//                                    [--device <udid>, with --target simulator]
//                                    [--build-number <n>]
//                                    [--config <file>]
//
// The app has the version and the build number of uno.config.json, its version and build,
// which the resources phase writes (see xcode.mjs); --build-number gives another build number, as
// a build setting of xcodebuild, UNO_BUILD_NUMBER, which that phase reads. The result has both, as
// the app has them.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { CommandError, emit, fail, run, step } from '../../../lib/output.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { DISTRIBUTIONS, projectBundleId } from '../../../lib/apple.js'
import { requireAppId } from '../../../lib/app-id.js'
import { recordBuild } from '../../../lib/builds.js'
import { buildNumberOf, checkBuildNumber } from '../../../lib/build-number.js'
import { projectId } from '../../../lib/credentials.js'
import { signingFor } from './credentials.mjs'
import { signApp } from './sign.mjs'
import { exec as execIn, prepare, writeXcodeEnv } from './xcode.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/build/ios/build.mjs [--target device|simulator] [--configuration release|debug] [--distribution app-development|ad-hoc|app-store|enterprise] [--team <id> [--device <udid>] | --identity <name> | --identity-p12 <file> | --managed [--certificate <id>] | --unsigned] [--profile <file>] [--device <udid>, with --target simulator] [--build-number <n>] [--config <file>]'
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

// A key of the Info.plist of an app, as it is.
function infoPlist(app_path, key) {
    return exec('plutil', ['-extract', key, 'raw', path.join(app_path, 'Info.plist')])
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

// The method of the export options of xcodebuild -exportArchive for each distribution.
const EXPORT_METHODS = {
    'app-development': 'debugging',
    'ad-hoc': 'release-testing',
    'app-store': 'app-store-connect',
    enterprise: 'enterprise',
}

// Whether Xcode archives and exports the build for its distribution: when it signs one that is not
// for development, which xcodebuild build cannot.
const exports = (options) =>
    options.target === 'device' && Boolean(options.team) && options.distribution !== 'app-development'

// The export options of a distribution, signed by Xcode with the team: the build number stays the
// one of the project, and the export stays here, not uploaded.
function exportOptions(options) {
    const entries = {
        method: EXPORT_METHODS[options.distribution],
        signingStyle: 'automatic',
        teamID: options.team,
        destination: 'export',
        ...(options.distribution === 'app-store' ? { manageAppVersionAndBuildNumber: false } : {}),
    }
    const value = (v) => (typeof v === 'boolean' ? `<${v}/>` : `<string>${v}</string>`)
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${Object.entries(entries)
    .map(([key, v]) => `    <key>${key}</key>\n    ${value(v)}`)
    .join('\n')}
</dict>
</plist>
`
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

// Where the app of uno run goes: <dist>/run/ios/device or <dist>/run/ios/simulator, for the device or the
// simulator of --device.
function runDir(uno_config, { target }) {
    return path.join(cwd, uno_config.dist, `run/ios/${target}`)
}

// How the build is signed, as --signing says it: undefined for the simulator, which Xcode signs ad hoc.
function signingOf(options) {
    if (options.target === 'simulator') return undefined
    return ['team', 'identity', 'identity-p12', 'managed', 'unsigned'].find((name) => options[name])
}

// The version and the build number of an app, as its Info.plist has them.
async function appVersion(app_path) {
    return {
        version: await infoPlist(app_path, 'CFBundleShortVersionString'),
        buildNumber: await infoPlist(app_path, 'CFBundleVersion'),
    }
}

// The name of a build, without extension: the one of the app Xcode built, and what it is when it
// is not the one of the App Store (see above), like three-brawlers-ad-hoc.
function buildName(app, options) {
    const kind =
        options.target === 'simulator'
            ? 'simulator'
            : options.unsigned
              ? 'unsigned'
              : options.distribution !== 'app-store' && options.distribution
    const debug = options.configuration === 'debug' && 'debug'
    return [app.replace(/\.app$/, ''), kind, debug].filter(Boolean).join('-')
}

// The app in Payload/, zipped as an .ipa next to it, which installs on a device or uploads as it
// is. In Payload/, the app has the name Xcode gave it, app.
async function packIpa(app_path, app) {
    const ipa_path = app_path.replace(/\.app$/, '.ipa')
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-ipa-'))
    try {
        const payload_dir = path.join(work_dir, 'Payload')
        await mkdir(payload_dir)
        await cp(app_path, path.join(payload_dir, app), {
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

// Resolves to { ipa | app, version, buildNumber, dsyms, log }: the path of the .ipa, or of the app
// when there is none, the version and the build number of the app, and the paths of its dSYMs and
// of the log of xcodebuild. signing is the { signer, profile } of credentials.mjs, when sign.mjs signs.
async function buildApp(uno_config, options, build_dir, signing) {
    const target_options = TARGETS[options.target]
    const configuration = CONFIGURATIONS[options.configuration]
    const log_path = path.join(build_dir, 'xcodebuild.log')
    // Kept between builds, out of the history, so that Xcode only builds again what changed.
    const derived_dir = path.join(cwd, uno_config.dist, 'xcode')

    const details = [
        configuration,
        target_options.sdk,
        ...(options.target === 'device' && !options.unsigned ? [options.distribution] : []),
        ...(options.team ? [`team ${options.team}`] : []),
        ...(options.unsigned ? ['unsigned'] : []),
    ]
    // A distribution Xcode signs is archived, into a folder of its own, and exported from there; the
    // archive goes once the build has its .ipa and its dSYMs.
    const archive_dir = path.join(build_dir, 'archive')
    const archive_path = path.join(archive_dir, 'App.xcarchive')
    await rm(archive_dir, { recursive: true, force: true })
    try {
        return await compile(options, build_dir, signing, { derived_dir, archive_dir, archive_path, log_path, details })
    } finally {
        await rm(archive_dir, { recursive: true, force: true })
    }
}

async function compile(options, build_dir, signing, { derived_dir, archive_dir, archive_path, log_path, details }) {
    const target_options = TARGETS[options.target]
    const configuration = CONFIGURATIONS[options.configuration]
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
                ...(exports(options) ? ['archive', '-archivePath', archive_path] : ['build']),
                // Prepare ran above, and the resources phase reads the same config.
                'UNO_SKIP_PREPARE=YES',
                `UNO_CONFIG=${path.resolve(cwd, options.config)}`,
                ...(options['build-number'] ? [`UNO_BUILD_NUMBER=${options['build-number']}`] : []),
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
    // They have the name of the build (see above). In the folder of uno run, the ones of an earlier
    // build of its kind are replaced, and its .ipa goes, which this one may not make.
    const products_dir = exports(options)
        ? path.join(archive_path, 'Products/Applications')
        : path.join(derived_dir, 'Build/Products', `${configuration}-${target_options.sdk}`)
    const app = builtApp(products_dir)
    const name = buildName(app, options)
    const app_path = path.join(build_dir, `${name}.app`)
    const dsyms = [
        [
            exports(options)
                ? path.join(archive_path, 'dSYMs', `${app}.dSYM`)
                : path.join(products_dir, `${app}.dSYM`),
            `${name}.app.dSYM`,
        ],
        [
            path.join(
                SOURCES_DIR,
                'uno.xcframework',
                target_options.slice,
                'dSYMs/uno.framework.dSYM',
            ),
            `${name}.uno.dSYM`,
        ],
    ]
    for (const file of [`${name}.app`, `${name}.ipa`, ...dsyms.map(([, file]) => file)]) {
        await rm(path.join(build_dir, file), { recursive: true, force: true })
    }
    const copied = []
    for (const [from, file] of dsyms) {
        if (!existsSync(from)) continue
        await cp(from, path.join(build_dir, file), { recursive: true })
        copied.push(path.join(build_dir, file))
    }

    const ipa_path = path.join(build_dir, `${name}.ipa`)
    if (exports(options)) {
        // Xcode signs the archive for development, and the export again for its distribution,
        // which keeps the version and the build number of the archive.
        const ipa = await step(`Exporting for ${options.distribution} with Xcode`, () =>
            exportArchive(archive_path, archive_dir, options, ipa_path),
        )
        const version = await appVersion(path.join(products_dir, app))
        return { ipa, ...version, dsyms: copied, log: log_path }
    }
    await cp(path.join(products_dir, app), app_path, { recursive: true })

    if (signing) {
        await step(`Signing (${signing.signer.label}, ${signing.profile.name})`, () =>
            signApp(app_path, signing.signer, signing.profile),
        )
    }
    const version = await appVersion(app_path)
    // A device build to install or upload is its .ipa, which has the app: it does not stay next to
    // it. The one of uno run, or an unsigned one, is its app.
    if (options.target !== 'device' || options.unsigned || options.device) {
        return { app: app_path, ...version, dsyms: copied, log: log_path }
    }
    const ipa = await step('Packing the .ipa', () => packIpa(app_path, app))
    await rm(app_path, { recursive: true, force: true })
    return { ipa, ...version, dsyms: copied, log: log_path }
}

// Exports the archive for the distribution of options, signed by Xcode with the team, which creates
// the certificate and the profile it needs. The .ipa goes to ipa_path, and its log next to it;
// resolves to the path of the .ipa.
async function exportArchive(archive_path, archive_dir, options, ipa_path) {
    const export_dir = path.join(archive_dir, 'export')
    const plist_path = path.join(archive_dir, 'ExportOptions.plist')
    await writeFile(plist_path, exportOptions(options))
    const log_path = path.join(path.dirname(ipa_path), 'xcodebuild-export.log')
    try {
        await xcodebuild(
            [
                '-exportArchive',
                '-archivePath',
                archive_path,
                '-exportPath',
                export_dir,
                '-exportOptionsPlist',
                plist_path,
                '-allowProvisioningUpdates',
            ],
            log_path,
        )
    } catch (error) {
        throw exportError(error, log_path)
    }
    const exported = readdirSync(export_dir).find((file) => file.endsWith('.ipa'))
    if (!exported) {
        fail(`Xcode exported no .ipa in ${path.relative(cwd, export_dir)}.`, { code: 'build_failed' })
    }
    await cp(path.join(export_dir, exported), ipa_path)
    return ipa_path
}

// The error of a failed export, with why, when the logs of distribution Xcode keeps say it: its
// error says little, like "Signing certificate is invalid.", and they say which and what is wrong
// with it. Their folder goes in logs.
function exportError(error, log_path) {
    const logs = /Created bundle at path "([^"]+\.xcdistributionlogs)"/.exec(
        readFileSync(log_path, 'utf8'),
    )?.[1]
    if (!logs || !existsSync(logs)) return error
    const reasons = readdirSync(logs)
        .filter((file) => file.endsWith('.log'))
        .flatMap((file) => readFileSync(path.join(logs, file), 'utf8').split('\n'))
        .map((line) => /(Signing certificate ".+?".*?is not valid for code signing\..*)$/.exec(line)?.[1])
        .filter(Boolean)
    const reason = reasons[0]
    error.details = { ...error.details, logs }
    if (reason) {
        error.message = `${error.message} ${reason}`
        error.details.hint =
            'Remove that certificate from the keychain, or import a valid .p12 of the team into it, and build again.'
    }
    return error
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
                target: { type: 'string', default: 'device' },
                configuration: { type: 'string', default: 'release' },
                distribution: { type: 'string' },
                identity: { type: 'string' },
                'identity-p12': { type: 'string' },
                profile: { type: 'string' },
                team: { type: 'string' },
                device: { type: 'string' },
                managed: { type: 'boolean' },
                certificate: { type: 'string' },
                unsigned: { type: 'boolean' },
                'build-number': { type: 'string' },
            },
        }).values
    } catch (error) {
        usageError(error.message)
    }
    if (options['build-number'] !== undefined) {
        const valid = checkBuildNumber(options['build-number'])
        if (valid !== true) {
            fail(valid, {
                code: 'invalid_arg',
                exitCode: 2,
                arg: 'build-number',
                value: options['build-number'],
            })
        }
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
    if (options.target === 'simulator') {
        const device_only = [...signers, 'profile', 'distribution', 'certificate'].filter(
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
    if (signer === 'unsigned' && (options.profile || options.distribution)) {
        usageError(
            '--unsigned builds without signing: pass it without --profile or --distribution.',
        )
    }
    options.distribution ??= 'app-development'
    if (signer === 'team') {
        if (options.profile) {
            usageError('--team signs with what Xcode makes: pass it without --profile.')
        }
    }
    if (options.certificate && signer !== 'managed') {
        usageError('--certificate only applies with --managed.')
    }
    if (options.device && options.distribution !== 'app-development') {
        usageError('--device only applies to development builds: Xcode registers it in the team.')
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

    // A signed device build registers the app id in Apple, by Xcode or by its profile, for good.
    if (options.target === 'device' && !options.unsigned) requireAppId(bundleId(), 'A signed build for a device')

    const uno_config = loadUnoConfig(cwd, options.config)
    const what = {
        target: options.target,
        configuration: options.configuration,
        ...(options.target === 'device' && !options.unsigned ? { distribution: options.distribution } : {}),
        ...(signingOf(options) ? { signing: signingOf(options) } : {}),
    }
    // A build of uno run replaces the one of its kind; one of uno build goes into the history.
    if (options.device) {
        const build_dir = runDir(uno_config, options)
        await mkdir(build_dir, { recursive: true })
        return build(uno_config, options, what, build_dir)
    }
    return recordBuild(cwd, uno_config.dist, 'ios', what, (build_dir) => build(uno_config, options, what, build_dir))
}

// Builds into build_dir and resolves to the result: what the build is, and what it made.
async function build(uno_config, options, what, build_dir) {
    // The identity and the profile first, so that a missing one fails before the build.
    const signs = options.target === 'device' && !options.team && !options.unsigned
    const signing = signs
        ? await signingFor(options, bundleId(), build_dir, () =>
              projectId(path.resolve(cwd, options.config)),
          )
        : undefined
    // So that the project also builds in Xcode, with the node and uno of this Mac.
    writeXcodeEnv(cwd)
    // The bundle goes first: it is quick and finds the errors in the code before a download.
    await prepare(cwd, uno_config)
    const build_number = buildNumberOf(uno_config, options['build-number'])
    // An upload to App Store Connect takes a build number once: without one of its own, the build
    // goes with the one of the Xcode project, which an earlier upload may have taken.
    if (options.distribution === 'app-store' && build_number === undefined) {
        emit('warn', {
            text: 'There is no build in uno.config.json: the build goes with the one of the Xcode project, which App Store Connect takes once.',
            hint: 'Add "build": 1 to uno.config.json, and make it greater for each upload, or pass --build-number.',
        })
    }
    const { version, buildNumber, ...built } = await buildApp(
        uno_config,
        options,
        build_dir,
        signing,
    )
    return {
        platform: 'ios',
        ...what,
        version,
        buildNumber,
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
