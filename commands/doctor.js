// Checks that the environment can build for Android and for iOS. Its result has each check, as
// { platform, label, passed }, and the platforms that are ready; when a check fails, it is a
// not_ready error with the same checks.
//
// Usage: uno doctor
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fail, parseFlags, resolveArgs, run } from '../lib/args.js'
import { jdkRange, projectJdk } from './build/android/jdk.mjs'
import { findAndroidSdk } from './build/android/sdk.mjs'

function hasCommand(command, args = ['--version']) {
    const result = spawnSync(command, args, { stdio: 'ignore' })
    return !result.error && result.status === 0
}

function androidChecks() {
    const sdk = findAndroidSdk()
    const { home, newest, gradle } = projectJdk()
    const range = jdkRange(newest).replace(' to ', '–')
    return [
        ['Android SDK', Boolean(sdk)],
        ['adb', Boolean(sdk) && hasCommand(join(sdk, 'platform-tools/adb'), ['version'])],
        [`JDK ${range}${gradle ? ' · Gradle ' + gradle : ''}`, Boolean(home)],
    ]
}

function iosChecks() {
    return [
        ['macOS', process.platform === 'darwin'],
        ['Xcode', hasCommand('xcodebuild', ['-version'])],
        ['xcrun', hasCommand('xcrun', ['--version'])],
    ]
}

const PLATFORMS = [
    ['android', androidChecks],
    ['ios', iosChecks],
]

function main() {
    resolveArgs(
        {},
        parseFlags(
            {},
            { description: 'Checks that the environment can build for Android and for iOS.' },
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
