// Builds the app for Android with Gradle, from the project of platforms/android, into a folder of its own of the history
// of the builds, <dist>/builds/<id> (see lib/builds.js): a debug APK for the emulator and devices, with arm64-v8a,
// armeabi-v7a and x86_64. "uno build --platform android" runs it. Its result is
// { id, platform, apk | aab, variant, format, signing, keystore, abi, version, buildNumber, log }.
//
// The app has the version and the build number of uno.config.json, its version and build, as versionName and
// versionCode, which app/build.gradle reads; --build-number gives another build number, which Gradle gets as
// -Puno.build. Google Play takes each versionCode once for an app (see lib/build-number.js).
//
// With --release, the build is a release one instead, not debuggable: an APK, <project>.apk, or with --format aab the
// bundle that Google Play takes, <project>.aab. sign.mjs signs it after Gradle, with the key of --keystore or the upload
// key kept for the project, which uno credentials makes; without either, it fails before the build. With --unsigned, it
// stays unsigned, as Gradle makes it, which installs nowhere until it is signed. The debug one is <project>.apk too:
// the name is the project only, since its folder has that build only, and its build.json says what it is.
//
// With --abi, for uno run, the APK goes into <dist>/run/android instead, out of the history, replacing the earlier one
// of its kind, with the native libraries of that ABI only, the one of the device where it runs: half the size, and
// quicker to install. So the builds of the history are always for every device.
//
// It bundles the code and downloads the runtime first, the AAR build.uno:runtime in a Maven repository of the cache
// of ~/.uno/runtime, which the Gradle project takes from there, and then runs the Gradle wrapper of the project, whose
// log it keeps in the build folder. It needs no Android Studio: a JDK that the Gradle of the project takes (see jdk.mjs),
// and the Android SDK, in ANDROID_HOME or where the command-line tools install it by default. Gradle installs the
// packages of the SDK that the build lacks, once their licenses are accepted. Gradle prints nothing: its log goes into
// gradle.log, and when it fails, the error has what went wrong.
//
// Usage: node commands/build/android/build.mjs [--release [--format apk|aab]
//                                               [--keystore <file> | --unsigned]]
//                                              [--abi arm64-v8a|armeabi-v7a|x86_64] [--config <file>]
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { buildNumberOf, checkBuildNumber } from '../../../lib/build-number.js'
import { recordBuild } from '../../../lib/builds.js'
import { projectId } from '../../../lib/credentials.js'
import { CommandError, emit, emitExec, fail, run, step } from '../../../lib/output.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { bundleNative, ensureRuntime, exec, homePath, readRuntimeVersion } from '../native.mjs'
import { jdkRange, jdkTool, projectJdk, rejection } from './jdk.mjs'
import { androidSdk } from './sdk.mjs'
import { releaseKey, signAab, signApk } from './sign.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/build/android/build.mjs [--release [--format apk|aab] [--keystore <file> | --unsigned]] [--abi arm64-v8a|armeabi-v7a|x86_64] [--build-number <n>] [--config <file>]'
const FORMATS = ['apk', 'aab']
const PROJECT_DIR = path.join(cwd, 'platforms/android')

// The Maven repository of build.uno:runtime of the release given, which the zip of the release has as maven/. The jar
// tool of the JDK, which Gradle needs anyway, extracts it on any system.
function ensureRuntimeRepository(version) {
    const jar = jdkTool('jar')
    return ensureRuntime({
        version,
        platform: 'android',
        asset: 'uno-android.zip',
        name: 'maven',
        label: 'build.uno:runtime',
        unzip: (zip_path, dir) => exec(jar, ['xf', zip_path], { cwd: dir, announce: true }),
    })
}

// Runs the Gradle wrapper with its output in log_path. When it fails, the error has what Gradle said, its section
// "What went wrong", as its output, and the log.
function gradle(args, sdk, log_path) {
    const [command, command_args] =
        process.platform === 'win32' ? ['gradlew.bat', args] : ['sh', ['gradlew', ...args]]
    emitExec(command, command_args)
    return new Promise((resolve, reject) => {
        const child = spawn(command, command_args, {
            cwd: PROJECT_DIR,
            env: { ...process.env, ANDROID_HOME: sdk, JAVA_HOME: projectJdk().home },
            shell: process.platform === 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        let output = ''
        child.stdout.on('data', (data) => (output += data))
        child.stderr.on('data', (data) => (output += data))
        child.on('error', (error) =>
            reject(new CommandError(`Failed to run the Gradle wrapper: ${error.message}`)),
        )
        child.on('close', async (code) => {
            await writeFile(log_path, output)
            if (code === 0) return resolve()
            const text = output.replaceAll('\r\n', '\n')
            const wrong = text.match(/\* What went wrong:\n([\s\S]*?)\n\* Try:/)
            const reason = wrong ? wrong[1].trim() : text.trim().split('\n').slice(-10).join('\n')
            // Gradle cannot read the classes of a JDK newer than it: their major version is that of the JDK plus 44.
            const major = reason.match(/Unsupported class file major version (\d+)/)?.[1]
            const log_hint = `The whole log is in ${path.relative(cwd, log_path)}.`
            reject(
                new CommandError(`Gradle failed with exit code ${code}.`, {
                    code: 'build_failed',
                    output: reason,
                    log: log_path,
                    hint: major
                        ? `The Gradle of the project does not support JDK ${major - 44}. Set JAVA_HOME to a JDK 17 or 21, and check org.gradle.java.home in gradle.properties, then restart uno. ${log_hint}`
                        : log_hint,
                }),
            )
        })
    })
}

// A project made before uno took the build number has versionCode = 1 in its app/build.gradle,
// which Gradle builds with whatever the build number: it fails instead of going to Google Play
// with one it has taken.
function checkBuildGradle(build_number) {
    if (build_number === undefined) return
    const gradle_path = path.join(PROJECT_DIR, 'app/build.gradle')
    if (
        !existsSync(gradle_path) ||
        readFileSync(gradle_path, 'utf8').includes("gradleProperty('uno.build')")
    )
        return
    fail(`${path.relative(cwd, gradle_path)} does not take the build number of uno.config.json.`, {
        code: 'outdated_project',
        hint: "In its defaultConfig, replace the line of versionCode with `versionCode = (providers.gradleProperty('uno.build').getOrNull() ?: config.build ?: 1) as Integer`.",
    })
}

// Fails without a JDK that the Gradle of the project takes, and warns when it is not the one of JAVA_HOME or the PATH.
function checkJdk() {
    const { home, version, newest, rejected, gradle } = projectJdk()
    const reason = rejected[0] && rejection(rejected[0], newest, gradle)
    if (!home) {
        fail(reason ? `${reason}.` : 'No JDK was found for the Android build.', {
            code: 'not_installed',
            hint: `Install a JDK ${jdkRange(newest)}, or set JAVA_HOME to one, then restart uno.`,
        })
    }
    if (reason) emit('warn', { text: `${reason}: the build uses JDK ${version}, in ${homePath(home)}.` })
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
                release: { type: 'boolean', default: false },
                format: { type: 'string', default: 'apk' },
                keystore: { type: 'string' },
                unsigned: { type: 'boolean', default: false },
                abi: { type: 'string' },
                config: { type: 'string', default: 'uno.config.json' },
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
    if (!FORMATS.includes(options.format)) {
        fail(`Invalid format: ${options.format} (options: ${FORMATS.join(', ')})`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'format',
            value: options.format,
            options: FORMATS.map((value) => ({ value })),
        })
    }
    const release_only = ['keystore', 'unsigned'].filter((name) => options[name])
    if (options.format === 'aab') release_only.push('format')
    if (!options.release && release_only.length > 0) {
        usageError(
            `${release_only.map((name) => `--${name}`).join(', ')} only ${release_only.length === 1 ? 'applies' : 'apply'} with --release.`,
        )
    }
    if (options.unsigned && options.keystore) {
        usageError('--unsigned builds without signing: pass it without --keystore.')
    }
    return options
}

async function main() {
    const options = parseOptions()
    if (!existsSync(PROJECT_DIR)) {
        fail(`The Gradle project was not found: ${path.relative(cwd, PROJECT_DIR)}`, {
            code: 'no_platform',
        })
    }

    const uno_config = loadUnoConfig(cwd, options.config)
    const build_number = buildNumberOf(uno_config, options['build-number'])
    checkBuildGradle(build_number)
    // Google Play takes a versionCode once: without one of its own, the build goes with 1, which
    // the first upload takes.
    if (options.release && build_number === undefined) {
        emit('warn', {
            text: 'There is no build in uno.config.json: the build goes with versionCode 1, which Google Play takes once.',
            hint: 'Add "build": 1 to uno.config.json, and make it greater for each upload, or pass --build-number.',
        })
    }
    const sdk = androidSdk()
    checkJdk()
    const what = {
        variant: options.release ? 'release' : 'debug',
        format: options.format,
        signing: !options.release ? 'debug' : options.unsigned ? 'unsigned' : 'keystore',
    }
    // A build of uno run replaces the one of its kind; one of uno build goes into the history.
    if (options.abi) {
        const build_dir = path.join(cwd, uno_config.dist, 'run/android')
        await mkdir(build_dir, { recursive: true })
        return build(uno_config, options, sdk, build_number, build_dir)
    }
    return recordBuild(cwd, uno_config.dist, 'android', what, (build_dir) =>
        build(uno_config, options, sdk, build_number, build_dir),
    )
}

// Builds into build_dir and resolves to the result.
async function build(uno_config, options, sdk, build_number, build_dir) {
    // The key first, so that a missing or wrong one fails before the build.
    const key =
        options.release && !options.unsigned
            ? await releaseKey(
                  options,
                  options.keystore ? undefined : projectId(path.resolve(cwd, options.config)),
              )
            : undefined
    // The bundle goes first: it is quick and finds the errors in the code before a download.
    await bundleNative(cwd, uno_config)
    await ensureRuntimeRepository(readRuntimeVersion(cwd))

    const log_path = path.join(build_dir, 'gradle.log')
    const variant = options.release ? 'release' : 'debug'
    const aab = options.format === 'aab'
    const label = `(${[variant, aab && 'AAB', options.abi].filter(Boolean).join(', ')})`
    const task = !options.release ? 'assembleDebug' : aab ? 'bundleRelease' : 'assembleRelease'
    await step(`Compiling with Gradle ${label}`, () =>
        gradle(
            [
                task,
                '--console=plain',
                `-Puno.config=${path.resolve(cwd, options.config)}`,
                ...(options.abi ? [`-Puno.abi=${options.abi}`] : []),
                ...(build_number !== undefined ? [`-Puno.build=${build_number}`] : []),
            ],
            sdk,
            log_path,
        ),
    )

    // The build goes out of the folder of Gradle, which names it after the project and the variant,
    // as <project>-release-unsigned.apk, or <project>-release.aab even unsigned. Its name here is the
    // project only (see above). In the folder of uno run, it
    // replaces the one of an earlier build of its kind, and its .idsig.
    const outputs_dir = aab
        ? path.join(PROJECT_DIR, 'app/build/outputs/bundle', variant)
        : path.join(PROJECT_DIR, 'app/build/outputs/apk', variant)
    const built = readdirSync(outputs_dir).find((file) => file.endsWith(`.${options.format}`))
    const project = built.replace(new RegExp(`-${variant}(-unsigned)?\\.${options.format}$`), '')
    const output_path = path.join(build_dir, `${project}.${options.format}`)
    for (const file of [output_path, `${output_path}.idsig`]) await rm(file, { force: true })
    if (key) {
        const sign = aab
            ? () => signAab(path.join(outputs_dir, built), output_path, key)
            : () => signApk(sdk, path.join(outputs_dir, built), output_path, key)
        await step(`Signing (${homePath(key.keystore)})`, sign)
    } else {
        await cp(path.join(outputs_dir, built), output_path)
    }

    return {
        platform: 'android',
        [options.format]: output_path,
        variant,
        format: options.format,
        signing: !options.release ? 'debug' : key ? 'keystore' : 'unsigned',
        ...(key ? { keystore: homePath(key.keystore) } : {}),
        abi: options.abi ?? null,
        // What app/build.gradle makes them.
        version: uno_config.version ?? '0.1.0',
        buildNumber: String(build_number ?? 1),
        log: log_path,
    }
}

run(main)
