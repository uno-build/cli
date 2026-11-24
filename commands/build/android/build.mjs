// Builds the app for Android with Gradle, from the project of platforms/android, into <dist>/build/android: a debug APK
// for the emulator and devices, with arm64-v8a, armeabi-v7a and x86_64. "uno build --platform android" runs it. Its result is
// { platform, apk | aab, variant, format, signing, keystore, abi, log }.
//
// With --release, the build is a release one instead, not debuggable: an APK, <project>-release.apk, or with
// --format aab the bundle that Google Play takes, <project>-release.aab. sign.mjs signs it after Gradle, with the key of
// --keystore or the upload key uno keeps for the app; without either, it fails before the build. With --unsigned, it stays
// unsigned, as Gradle makes it: <project>-release-unsigned.apk, which installs nowhere until it is signed.
//
// With --abi, for uno run, the APK goes into <dist>/run/android instead, with the native libraries of that ABI only, the
// one of the device where it runs: half the size, and quicker to install. So the one of <dist>/build/android is always
// one for every device.
//
// It bundles the code and downloads the runtime first, the AAR build.uno:runtime in a Maven repository of the cache
// of ~/.uno/runtime, which the Gradle project takes from there, and then runs the Gradle wrapper of the project, whose
// log it keeps in the build folder. It needs no Android Studio: a JDK, which Gradle finds with JAVA_HOME or in the PATH,
// and the Android SDK, in ANDROID_HOME or where the command-line tools install it by default. Gradle installs the
// packages of the SDK that the build lacks, once their licenses are accepted. Gradle prints nothing: its log goes into
// gradle.log, and when it fails, the error has what went wrong.
//
// Usage: node commands/build/android/build.mjs [--release [--format apk|aab]
//                                               [--keystore <file> [--keystore-alias <alias>] | --unsigned]]
//                                              [--abi arm64-v8a|armeabi-v7a|x86_64] [--config <file>]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { CommandError, fail, run, step } from '../../../lib/output.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { bundleNative, ensureRuntime, exec, homePath, readRuntimeVersion } from '../native.mjs'
import { androidSdk } from './sdk.mjs'
import { releaseKey, signAab, signApk } from './sign.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/build/android/build.mjs [--release [--format apk|aab] [--keystore <file> [--keystore-alias <alias>] | --unsigned]] [--abi arm64-v8a|armeabi-v7a|x86_64] [--config <file>]'
const FORMATS = ['apk', 'aab']
const PROJECT_DIR = path.join(cwd, 'platforms/android')

// The Maven repository of build.uno:runtime of the release given, which the zip of the release has as maven/. The jar
// tool of the JDK, which Gradle needs anyway, extracts it on any system.
function ensureRuntimeRepository(version) {
    const jar = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/jar') : 'jar'
    return ensureRuntime({
        version,
        platform: 'android',
        asset: 'uno-android.zip',
        name: 'maven',
        label: 'build.uno:runtime',
        unzip: (zip_path, dir) => exec(jar, ['xf', zip_path], { cwd: dir }),
    })
}

// Runs the Gradle wrapper with its output in log_path. When it fails, the error has what Gradle said, its section
// "What went wrong", as its output, and the log.
function gradle(args, sdk, log_path) {
    const [command, command_args] =
        process.platform === 'win32' ? ['gradlew.bat', args] : ['sh', ['gradlew', ...args]]
    return new Promise((resolve, reject) => {
        const child = spawn(command, command_args, {
            cwd: PROJECT_DIR,
            env: { ...process.env, ANDROID_HOME: sdk },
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
            const wrong = output.match(/\* What went wrong:\n([\s\S]*?)\n\* Try:/)
            const reason = wrong ? wrong[1].trim() : output.trim().split('\n').slice(-10).join('\n')
            reject(
                new CommandError(`Gradle failed with exit code ${code}.`, {
                    code: 'build_failed',
                    output: reason,
                    log: log_path,
                    hint: `The whole log is in ${path.relative(cwd, log_path)}.`,
                }),
            )
        })
    })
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
                'keystore-alias': { type: 'string' },
                unsigned: { type: 'boolean', default: false },
                abi: { type: 'string' },
                config: { type: 'string', default: 'uno.config.json' },
            },
        }).values
    } catch (error) {
        usageError(error.message)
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
    const release_only = ['keystore', 'keystore-alias', 'unsigned'].filter((name) => options[name])
    if (options.format === 'aab') release_only.push('format')
    if (!options.release && release_only.length > 0) {
        usageError(
            `${release_only.map((name) => `--${name}`).join(', ')} only ${release_only.length === 1 ? 'applies' : 'apply'} with --release.`,
        )
    }
    if (options.unsigned && (options.keystore || options['keystore-alias'])) {
        usageError(
            '--unsigned builds without signing: pass it without --keystore or --keystore-alias.',
        )
    }
    return options
}

// The application id of the project, which names the upload key uno keeps for it.
function applicationId() {
    const gradle_path = path.join(PROJECT_DIR, 'app/build.gradle')
    const found = existsSync(gradle_path)
        ? /applicationId\s*=?\s*['"]([^'"]+)['"]/.exec(readFileSync(gradle_path, 'utf8'))?.[1]
        : undefined
    return found ?? fail('The Gradle project has no applicationId.', { code: 'build_failed' })
}

async function main() {
    const options = parseOptions()
    if (!existsSync(PROJECT_DIR)) {
        fail(`The Gradle project was not found: ${path.relative(cwd, PROJECT_DIR)}`, {
            code: 'no_platform',
        })
    }

    const uno_config = loadUnoConfig(cwd, options.config)
    const sdk = androidSdk()
    const build_dir = path.join(cwd, uno_config.dist, options.abi ? 'run/android' : 'build/android')
    await mkdir(build_dir, { recursive: true })
    // The key first, so that a missing or wrong one fails before the build.
    const key =
        options.release && !options.unsigned
            ? await releaseKey(options, applicationId())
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
            ],
            sdk,
            log_path,
        ),
    )

    // The build goes out of the folder of Gradle, which names it after the project. The build folder keeps only it.
    const outputs_dir = aab
        ? path.join(PROJECT_DIR, 'app/build/outputs/bundle', variant)
        : path.join(PROJECT_DIR, 'app/build/outputs/apk', variant)
    const built = readdirSync(outputs_dir).find((file) => file.endsWith(`.${options.format}`))
    for (const file of readdirSync(build_dir)) {
        if (/\.(apk|aab|idsig)$/.test(file)) await rm(path.join(build_dir, file))
    }
    let output_path = path.join(build_dir, built)
    if (key) {
        // The signed one loses the -unsigned of its name.
        output_path = path.join(build_dir, built.replace(/-unsigned(?=\.\w+$)/, ''))
        const sign = aab
            ? () => signAab(path.join(outputs_dir, built), output_path, key)
            : () => signApk(sdk, path.join(outputs_dir, built), output_path, key)
        await step(`Signing (${key.alias}, ${homePath(key.keystore)})`, sign)
    } else {
        await cp(path.join(outputs_dir, built), output_path)
    }

    return {
        platform: 'android',
        [options.format]: output_path,
        variant,
        format: options.format,
        signing: !options.release ? 'debug' : key ? 'keystore' : 'unsigned',
        ...(key ? { keystore: homePath(key.keystore), alias: key.alias } : {}),
        abi: options.abi ?? null,
        log: log_path,
    }
}

run(main)
