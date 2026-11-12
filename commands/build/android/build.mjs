// Builds the app for Android with Gradle, from the project of platforms/android, into <dist>/build/android: a debug APK
// for the emulator and devices, with arm64-v8a and x86_64. "uno build android" runs it, and passes its gutter in
// UNO_GUTTER.
//
// It bundles the code and downloads the runtime first, the AAR build.uno:runtime in a Maven repository of the cache
// of ~/.uno/runtime, which the Gradle project takes from there, and then runs the Gradle wrapper of the project, whose
// log it keeps in the build folder. It needs no Android Studio: a JDK, which Gradle finds with JAVA_HOME or in the PATH,
// and the Android SDK, in ANDROID_HOME or where the command-line tools install it by default. Gradle installs the
// packages of the SDK that the build lacks, once their licenses are accepted.
//
// Usage: node commands/build/android/build.mjs [--config <file>]
import { existsSync, readdirSync } from 'node:fs'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { fail, run } from '../../../lib/args.js'
import { spinner } from '../../../lib/spinner.js'
import { colorize, colors, success } from '../../../lib/style.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { bundleNative, ensureRuntime, exec, readRuntimeVersion } from '../native.mjs'

const cwd = process.cwd()
const USAGE = 'Usage: node commands/build/android/build.mjs [--config <file>]'
const PROJECT_DIR = path.join(cwd, 'platforms/android')

// Where the command-line tools of each system install the SDK by default, as Android Studio does.
const DEFAULT_SDK = {
    darwin: path.join(homedir(), 'Library/Android/sdk'),
    linux: path.join(homedir(), 'Android/Sdk'),
    win32: path.join(process.env.LOCALAPPDATA ?? '', 'Android/Sdk'),
}

function androidSdk() {
    const sdk =
        process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || DEFAULT_SDK[process.platform]
    if (!sdk || !existsSync(sdk)) {
        fail(
            'The Android SDK was not found. Install it with the command-line tools of Android and set ANDROID_HOME to it.',
        )
    }
    return sdk
}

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

// Runs the Gradle wrapper with its output in log_path. When it fails, the error says what Gradle said, its section
// "What went wrong", and where the whole log is.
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
            reject(new Error(`Failed to run the Gradle wrapper: ${error.message}`)),
        )
        child.on('close', async (code) => {
            await writeFile(log_path, output)
            if (code === 0) return resolve()
            const wrong = output.match(/\* What went wrong:\n([\s\S]*?)\n\* Try:/)
            const reason = wrong ? wrong[1].trim() : output.trim().split('\n').slice(-10).join('\n')
            reject(
                new Error(
                    `Gradle failed with exit code ${code}.\n${reason}\nThe whole log is in ${path.relative(cwd, log_path)}.`,
                ),
            )
        })
    }).catch((error) => fail(error.message))
}

function parseOptions() {
    try {
        return parseArgs({
            args: process.argv.slice(2),
            options: { config: { type: 'string', default: 'uno.config.json' } },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
}

async function main() {
    const options = parseOptions()
    if (!existsSync(PROJECT_DIR)) {
        fail(`The Gradle project was not found: ${path.relative(cwd, PROJECT_DIR)}`)
    }

    const start = performance.now()
    const uno_config = loadUnoConfig(cwd, options.config)
    const sdk = androidSdk()
    const build_dir = path.join(cwd, uno_config.dist, 'build/android')
    await mkdir(build_dir, { recursive: true })
    // The bundle goes first: it is quick and finds the errors in the code before a download.
    bundleNative(cwd, uno_config)
    await ensureRuntimeRepository(readRuntimeVersion(cwd))

    const label = colorize('(debug)', colors.dim)
    await spinner(`Compiling with Gradle ${label}`, () =>
        gradle(
            [
                'assembleDebug',
                '--console=plain',
                `-Puno.config=${path.resolve(cwd, options.config)}`,
            ],
            sdk,
            path.join(build_dir, 'gradle.log'),
        ),
    )

    // The APK goes out of the folder of Gradle, which names it after the project. The build folder keeps only it.
    const outputs_dir = path.join(PROJECT_DIR, 'app/build/outputs/apk/debug')
    const apk = readdirSync(outputs_dir).find((file) => file.endsWith('.apk'))
    for (const file of readdirSync(build_dir)) {
        if (file.endsWith('.apk')) await rm(path.join(build_dir, file))
    }
    await cp(path.join(outputs_dir, apk), path.join(build_dir, apk))

    console.log(success(path.relative(cwd, path.join(build_dir, apk))))
    console.log(`\n${success(`Completed in ${Math.round(performance.now() - start)} ms`)}\n`)
}

run(main)
