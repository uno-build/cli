// Checks that the environment can build for a platform.
//
// Usage: uno doctor <android|ios>
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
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

const CHECKS = { android: androidChecks, ios: iosChecks }

function main() {
    const [platform] = process.argv.slice(2)
    const checks = CHECKS[platform]
    if (!checks) {
        console.error(`Usage: uno doctor <${Object.keys(CHECKS).join('|')}>`)
        process.exit(1)
    }
    let ok = true
    for (const [label, passed] of checks()) {
        console.log(`${passed ? '✔' : '✖'} ${label}`)
        ok &&= passed
    }
    console.log(ok ? `\nReady to build for ${platform}.` : `\nSome checks failed for ${platform}.`)
    process.exit(ok ? 0 : 1)
}

main()
