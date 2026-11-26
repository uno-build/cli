// The questions of uno build: the platform; for iOS where it runs, its configuration, how a device build is
// distributed and signed; for Android whether it is a release one, its format and how it is signed; and the config.
// commands/build.js asks them on the command line, and the TUI in a dialog of its own, so both
// ask the same.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineArgs } from '../../lib/args.js'
import { checkBuildNumber } from '../../lib/build-number.js'
import { CONFIG_ARG, signingArgs } from './ios/args.mjs'

// A device build of iOS: one not for the simulator, since the TUI never asks the target, which is a
// device then.
const forIosDevice = (args) => args.platform === 'ios' && args.target !== 'simulator'
const IOS_SIGNING = signingArgs(forIosDevice)
const { signing: _, ...IOS_REST } = IOS_SIGNING
// Whether an argument is of the platform; true before the platform is known, so that a flag is
// checked against every option it may have.
const onPlatform = (platform) => (args) => !args.platform || args.platform === platform
const forAndroidRelease = (args) => args.platform === 'android' && args.release
const signedWith = (way) => (args) => forAndroidRelease(args) && args.signing === way
// buildNumber of the config file, as the default of --build-number, or empty without a valid one:
// the builder reads the config too, and fails on a wrong one with what is wrong.
function configBuildNumber(config) {
    try {
        const { buildNumber } = JSON.parse(readFileSync(resolve(config), 'utf8'))
        return typeof buildNumber === 'number' && checkBuildNumber(buildNumber) === true
            ? String(buildNumber)
            : ''
    } catch {
        return ''
    }
}
const ANDROID_SIGNING = [
    { value: 'project', label: 'Project keystore', hint: '(the one uno keeps for the project)' },
    { value: 'keystore', label: 'Other keystore', hint: '(the .jks of --keystore, like in CI)' },
    { value: 'unsigned', label: 'Unsigned', hint: '(to sign it later)' },
]

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform should we build?',
        options: [
            { value: 'ios', label: 'iOS' },
            { value: 'android', label: 'Android' },
            { value: 'web', label: 'Web' },
        ],
        default: 'ios',
    },
    // Never asked: a build is for devices, to install or upload. One for the simulator, which uno
    // run makes itself, is for CI, like tests on a simulator, with --target simulator.
    target: {
        badge: 'target',
        description: 'Where should it run?',
        options: [
            { value: 'device', label: 'Device' },
            { value: 'simulator', label: 'Simulator' },
        ],
        default: 'device',
        ask: false,
        when: (args) => args.platform === 'ios',
    },
    // Never asked: release. A debug one, to debug the native code, is with --configuration debug.
    configuration: {
        badge: 'mode',
        description: 'Which configuration?',
        options: [
            { value: 'release', label: 'Release', hint: '(optimized, without debug symbols)' },
            { value: 'debug', label: 'Debug', hint: '(to debug the native code)' },
        ],
        default: 'release',
        ask: false,
        when: (args) => args.platform === 'ios',
    },
    // What the profile of a device build lets: App Store goes to TestFlight and the store, ad hoc
    // and development install on the devices registered in the team, and enterprise anywhere, for
    // an Enterprise team, which the TUI does not offer. Development by default, the only one that
    // needs no credentials, with the team of Xcode; the TUI starts on App Store.
    distribution: {
        badge: 'for',
        description: 'How will it be distributed?',
        options: [
            { value: 'app-store', label: 'App Store', hint: '(TestFlight and the store)' },
            { value: 'ad-hoc', label: 'Ad hoc', hint: '(devices registered in the team)' },
            {
                value: 'development',
                label: 'Development',
                hint: '(devices of the team, debuggable)',
            },
            { value: 'enterprise', label: 'Enterprise', hint: '(any device, Enterprise teams)' },
        ],
        default: 'development',
        when: forIosDevice,
    },
    // A release build of Android instead of the debug one, signed as --signing says.
    release: {
        badge: 'variant',
        description: 'For Android: a release build instead of a debug one',
        type: 'boolean',
        options: [
            { value: false, label: 'Debug', hint: '(debug APK, installs on any device)' },
            { value: true, label: 'Release', hint: '(signed APK or AAB, for the store)' },
        ],
        default: false,
        when: (args) => args.platform === 'android',
    },
    format: {
        badge: 'format',
        description: 'Which format?',
        options: [
            { value: 'aab', label: 'AAB', hint: '(to publish on Google Play)' },
            { value: 'apk', label: 'APK', hint: '(to install directly on a device)' },
        ],
        default: 'apk',
        when: (args) => args.platform === 'android' && args.release,
    },
    // How a device build of iOS, or a release build of Android, is signed. For Android: with the
    // keystore of the project, which uno credentials makes or imports, with another of --keystore,
    // or not at all. Without --signing, the flags given say which.
    signing: {
        ...IOS_SIGNING.signing,
        options: [
            ...IOS_SIGNING.signing.options.map((option) => ({
                ...option,
                when: (args) => onPlatform('ios')(args) && (!option.when || option.when(args)),
            })),
            ...ANDROID_SIGNING.map((option) => ({ ...option, when: onPlatform('android') })),
        ],
        default: (args, given = {}) =>
            args.platform === 'android'
                ? given.keystore
                    ? 'keystore'
                    : given.unsigned
                      ? 'unsigned'
                      : 'project'
                : IOS_SIGNING.signing.default(args, given),
        when: (args) => IOS_SIGNING.signing.when(args) || forAndroidRelease(args),
    },
    ...IOS_REST,
    keystore: {
        badge: 'keystore',
        description: 'Which keystore signs it?',
        placeholder: 'secret/upload.jks, or drop it here',
        path: true,
        default: () => process.env.UNO_KEYSTORE,
        required: true,
        validate: (file) => existsSync(resolve(file)) || `Keystore not found: ${file}`,
        when: signedWith('keystore'),
    },
    // What --signing unsigned says, which the builder takes.
    unsigned: {
        description: 'For Android: leave the release build unsigned, as Gradle makes it',
        type: 'boolean',
        default: true,
        ask: false,
        when: signedWith('unsigned'),
    },
    config: CONFIG_ARG,
    // The build number, which the stores take once for each app (see lib/build-number.js):
    // CFBundleVersion on iOS, versionCode on Android. Never asked: buildNumber of the config, which
    // is where it is changed, so the command of the TUI has it; --build-number overrides it, like
    // in CI, which may count its own. Without either, the app keeps the one of its native project.
    'build-number': {
        badge: 'build',
        description:
            'Build number, greater for each upload to the store (CFBundleVersion, versionCode); by default buildNumber of uno.config.json',
        default: (args) => configBuildNumber(args.config),
        validate: (value) => value === '' || checkBuildNumber(value),
        ask: false,
        when: (args) => args.platform !== 'web',
    },
})
