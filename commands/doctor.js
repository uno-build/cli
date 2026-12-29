// Checks that the environment can build for Android and, on a Mac, for iOS and macOS. Its result has the
// host platform, each check as { platform, label, passed }, and the platforms that are ready;
// when a check fails, it is a not_ready error with the same fields.
//
// Usage: uno doctor
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fail, parseFlags, resolveArgs, run } from '../lib/args.js'
import { jdkRange, projectJdk } from './build/android/jdk.mjs'
import { findAndroidSdk } from './build/android/sdk.mjs'

const CLI_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

function runCommand(command, args = ['--version']) {
    const result = spawnSync(command, args, { encoding: 'utf8' })
    if (result.error || result.status !== 0) return { passed: false }
    return { passed: true, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` }
}

function commandVersion(command, args, pattern) {
    const { passed, output } = runCommand(command, args)
    if (!passed) return [false]
    const match = output.match(pattern)
    return [true, match?.[1]]
}

function androidChecks() {
    const sdk = findAndroidSdk()
    const [adbOk, adbVersion] = sdk
        ? commandVersion(join(sdk, 'platform-tools/adb'), ['version'], /Android Debug Bridge version\s+([^\s]+)/)
        : [false]
    const { home, version, newest, gradle } = projectJdk()
    const range = jdkRange(newest).replace(' to ', '–')
    const jdkSpec = `${range}${gradle ? ' · Gradle ' + gradle : ''}`
    return [
        ['Android SDK', Boolean(sdk)],
        ['adb', adbOk, adbVersion],
        ['JDK', Boolean(home), home && version ? `${version} (${jdkSpec})` : jdkSpec],
    ]
}

function iosChecks() {
    const [xcodeOk, xcodeVersion] = commandVersion('xcodebuild', ['-version'], /Xcode\s+([^\s]+)/)
    const [xcrunOk, xcrunVersion] = commandVersion('xcrun', ['--version'], /version\s+([^\s.]+(?:\.[^\s.]+)*)/)
    return [
        ['Xcode', xcodeOk, xcodeVersion],
        ['xcrun', xcrunOk, xcrunVersion],
    ]
}

function macosChecks() {
    const [sdk_ok, version] = commandVersion('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], /(\d+(?:\.\d+)+)/)
    const clang = runCommand('xcrun', ['--sdk', 'macosx', '--find', 'clang++'])
    return [
        ['macOS SDK', sdk_ok && Number.parseInt(version, 10) >= 14, version],
        ['Clang++', clang.passed],
    ]
}

const PLATFORMS = [
    ['android', androidChecks],
    ['ios', iosChecks],
    ['macos', macosChecks],
]

export function doctorChecks(platform = process.platform, cwd = process.cwd()) {
    const platforms = PLATFORMS.filter(([name]) => name === 'android' || platform === 'darwin')
    const checks = platforms.flatMap(([name, platformChecks]) =>
        platformChecks().map(([label, passed, version]) => ({
            platform: name,
            label,
            passed,
            ...(version ? { version } : {}),
        })),
    )
    const failed = [
        ...new Set(checks.filter((check) => !check.passed).map((check) => check.platform)),
    ]
    const ready = platforms.map(([name]) => name).filter((name) => !failed.includes(name))
    const config = existsSync(join(cwd, 'uno.config.json'))
    return { platform, arch: process.arch, node: process.version, cli: CLI_VERSION, config, checks, ready, failed }
}

function main() {
    resolveArgs(
        {},
        parseFlags(
            {},
            { description: 'Checks that the environment can build for Android, iOS and macOS.' },
        ),
    )
    const { platform, arch, node, cli, config, checks, ready, failed } = doctorChecks()
    if (failed.length > 0) {
        fail(`Some checks failed for ${failed.join(' and ')}.`, {
            code: 'not_ready',
            platform,
            arch,
            node,
            cli,
            config,
            checks,
            ready,
        })
    }
    return { platform, arch, node, cli, config, checks, ready }
}

if (import.meta.main) run(main)
