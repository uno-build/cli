// Checks that the environment can build for iOS and for Android. Its result has each check, as
// { platform, label, passed }, and the platforms that are ready; when a check fails, it is a
// not_ready error with the same checks.
//
// Usage: uno doctor
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fail, parseFlags, resolveArgs, run } from '../lib/args.js'
import { jdkTool } from './build/android/jdk.mjs'
import { findAndroidSdk } from './build/android/sdk.mjs'

function hasCommand(command, args = ['--version']) {
    const result = spawnSync(command, args, { stdio: 'ignore' })
    return !result.error && result.status === 0
}

// The Android Gradle plugin needs a JDK 17 or newer, which Gradle finds with JAVA_HOME or in the PATH.
function javaVersion() {
    const java = jdkTool('java')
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
        ['A JDK 17 or newer is installed', javaVersion() >= 17 && hasCommand(jdkTool('jar'))],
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
    ['ios', iosChecks],
    ['android', androidChecks],
]

function main() {
    resolveArgs(
        {},
        parseFlags(
            {},
            { description: 'Checks that the environment can build for iOS and for Android.' },
        ),
    )
    const checks = PLATFORMS.flatMap(([platform, platformChecks]) =>
        platformChecks().map(([label, passed]) => ({ platform, label, passed })),
    )
    const failed = [
        ...new Set(checks.filter((check) => !check.passed).map((check) => check.platform)),
    ]
    const ready = PLATFORMS.map(([platform]) => platform).filter(
        (platform) => !failed.includes(platform),
    )
    if (failed.length > 0) {
        fail(`Some checks failed for ${failed.join(' and ')}.`, {
            code: 'not_ready',
            checks,
            ready,
        })
    }
    return { checks, ready }
}

run(main)
