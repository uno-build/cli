// Checks that the environment can build for a platform.
//
// Usage: uno doctor <android|ios>
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

function hasCommand(command, args = ['--version']) {
    const result = spawnSync(command, args, { stdio: 'ignore' })
    return !result.error && result.status === 0
}

function androidChecks() {
    const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
    return [
        ['ANDROID_HOME is set', Boolean(sdk)],
        ['Android SDK directory exists', Boolean(sdk) && existsSync(sdk)],
        [
            'adb is available',
            hasCommand('adb', ['version']) ||
                (Boolean(sdk) && existsSync(join(sdk, 'platform-tools/adb'))),
        ],
        ['Java is installed', hasCommand('java', ['-version'])],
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
