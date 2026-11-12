// Checks that the environment can build for iOS and for Android.
//
// Usage: uno doctor
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fail, run } from '../lib/args.js'
import { error, section, success } from '../lib/style.js'
import { findAndroidSdk } from './build/android/sdk.mjs'

function hasCommand(command, args = ['--version']) {
    const result = spawnSync(command, args, { stdio: 'ignore' })
    return !result.error && result.status === 0
}

// The Android Gradle plugin needs a JDK 17 or newer, which Gradle finds with JAVA_HOME or in the PATH.
function javaVersion() {
    const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin/java') : 'java'
    const result = spawnSync(java, ['-version'], { encoding: 'utf8' })
    return Number(/version "(\d+)/.exec(result.stderr ?? '')?.[1] ?? 0)
}

function androidChecks() {
    const sdk = findAndroidSdk()
    return [
        ['Android SDK found, in ANDROID_HOME or its default folder', Boolean(sdk)],
        [
            'adb is available',
            Boolean(sdk) && hasCommand(join(sdk, 'platform-tools/adb'), ['version']),
        ],
        ['A JDK 17 or newer is installed', javaVersion() >= 17],
    ]
}

function iosChecks() {
    return [
        ['Running on macOS', process.platform === 'darwin'],
        ['Xcode is installed', hasCommand('xcodebuild', ['-version'])],
        ['xcrun is available', hasCommand('xcrun', ['--version'])],
    ]
}

const PLATFORMS = [
    ['iOS', iosChecks],
    ['Android', androidChecks],
]

function main() {
    console.log(section('doctor', { background: 'lilac', bold: true }))
    const failed = []
    for (const [platform, checks] of PLATFORMS) {
        console.log(`${section(platform)}\n`)
        for (const [label, passed] of checks()) {
            console.log(passed ? success(label) : error(label))
            if (!passed && !failed.includes(platform)) failed.push(platform)
        }
    }
    console.log()
    if (failed.length > 0) fail(`Some checks failed for ${failed.join(' and ')}.`)
    console.log(`${success('Ready to build for iOS and Android.')}\n`)
}

run(main)
