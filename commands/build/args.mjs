// Shared build questions for the CLI and TUI. Only the CLI offers unsigned mobile builds.
// macOS builds use ad hoc signing locally or distribution identities from Uno or Keychain.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineArgs } from '../../lib/args.js'
import { checkBuildNumber } from '../../lib/build-number.js'
import { CONFIG_ARG, signingArgs } from './ios/args.mjs'
import { defaultDeveloperSigning, defaultStoreSigning, storeTeams } from './macos/sign.mjs'

// A device build of iOS: one not for the simulator, since the TUI never asks the target, which is a
// device then.
const forIosDevice = (args) => args.platform === 'ios' && args.target !== 'simulator'
const IOS_SIGNING = signingArgs(forIosDevice)
const { signing: _, ...IOS_REST } = IOS_SIGNING
// Whether an argument is of the platform; true before the platform is known, so that a flag is
// checked against every option it may have.
const onPlatform = (platform) => (args) => !args.platform || args.platform === platform
export const forDeveloperId = (args = {}) => args.platform === 'macos' && args.distribution === 'developer-id'
export const forMacStore = (args = {}) => args.platform === 'macos' && args.distribution === 'app-store'
export const IOS_DEVICE_DISTRIBUTIONS = [
    { value: 'app-store', label: 'App Store', hint: '(TestFlight and the store)' },
    { value: 'ad-hoc', label: 'Ad hoc', hint: '(devices registered in the team)' },
    { value: 'app-development', label: 'App development', hint: '(devices of the team, debuggable)' },
    { value: 'enterprise', label: 'Enterprise', hint: '(any device, Enterprise teams)' },
]
export const MAC_DISTRIBUTIONS = [
    { value: 'local', label: 'Local', hint: '(.app for this Mac, ad hoc signing)' },
    { value: 'developer-id', label: 'Developer ID', hint: '(direct download, signed DMG)' },
    { value: 'app-store', label: 'Mac App Store', hint: '(signed .pkg for App Store Connect)' },
]
const forAndroidRelease = (args) => args.platform === 'android' && args.release
const signedWith = (way) => (args) => forAndroidRelease(args) && args.signing === way
const ANDROID_SIGNING = [
    { value: 'project', label: 'Project keystore', hint: '(the one uno keeps for the project)' },
    { value: 'keystore', label: 'Other keystore', hint: '(the .jks of --keystore, like in CI)' },
]

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform should we build?',
        options: [
            { value: 'ios', label: 'iOS' },
            { value: 'android', label: 'Android' },
            { value: 'macos', label: 'macOS' },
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
        when: (args) => args.platform === 'ios' || args.platform === 'macos',
    },
    distribution: {
        badge: 'for',
        description: 'How will it be distributed?',
        options: [
            { value: 'app-store', label: 'App Store', hint: '(iOS and macOS)' },
            ...IOS_DEVICE_DISTRIBUTIONS.filter((option) => option.value !== 'app-store')
                .map((option) => ({ ...option, when: onPlatform('ios') })),
            ...MAC_DISTRIBUTIONS.filter((option) => option.value !== 'app-store')
                .map((option) => ({ ...option, when: onPlatform('macos') })),
        ],
        default: (args, given = {}) => {
            if (args.platform === 'macos') return given['developer-id'] ? 'developer-id' : 'local'
            return 'app-development'
        },
        when: (args) => forIosDevice(args) || args.platform === 'macos',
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
    // How a device build of iOS, or a release build of Android, is signed, or not at all, to sign it
    // later. For Android: with the keystore of the project, which uno credentials makes or imports,
    // or with another of --keystore. Without --signing, the flags given say which.
    signing: {
        ...IOS_SIGNING.signing,
        options: [
            ...IOS_SIGNING.signing.options
                .filter((option) => option.value !== 'unsigned')
                .map((option) => ({
                    ...option,
                    when: (args) => forMacStore(args) || forDeveloperId(args)
                        ? ['managed', 'keychain'].includes(option.value)
                        : onPlatform('ios')(args) && (!option.when || option.when(args)),
                })),
            ...ANDROID_SIGNING.map((option) => ({ ...option, when: onPlatform('android') })),
            {
                ...IOS_SIGNING.signing.options.find((option) => option.value === 'unsigned'),
                when: (args) => !forMacStore(args) && !forDeveloperId(args),
            },
        ],
        default: (args, given = {}) => {
            if (forMacStore(args)) return defaultStoreSigning(given.team)
            if (forDeveloperId(args)) return defaultDeveloperSigning(given['developer-id'])
            if (args.platform === 'android') return given.keystore ? 'keystore' : given.unsigned ? 'unsigned' : 'project'
            return IOS_SIGNING.signing.default(args, given)
        },
        when: (args) => forMacStore(args) || forDeveloperId(args) || IOS_SIGNING.signing.when(args) || forAndroidRelease(args),
    },
    'developer-id': {
        badge: 'identity',
        description: 'Developer ID Application name or SHA-1. To create one, run uno credentials macos certificate create developer-id --team <id>.',
        required: true,
        validate: (value) => value !== '-' || 'Omit --developer-id for local signing.',
        when: forDeveloperId,
    },
    'notary-profile': {
        badge: 'notary',
        description: 'Submit the DMG to Apple with this notarytool keychain profile.',
        warning: 'Entering a profile submits the DMG to Apple for notarization.',
        default: '',
        when: forDeveloperId,
    },
    'notary-issuer-id': {
        badge: 'issuer',
        description: 'Submit the DMG to Apple using the uno team key for this App Store Connect issuer ID.',
        default: '',
        validate: (value, args) => !value || (args['notary-profile']
            ? 'Choose either --notary-profile or --notary-issuer-id.'
            : /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) || 'Invalid notary issuer ID.'),
        when: forDeveloperId,
    },
    ...IOS_REST,
    team: {
        ...IOS_REST.team,
        when: (args) => forMacStore(args) || IOS_REST.team.when(args),
        options: (args) => forMacStore(args) ? storeTeams({ signing: args.signing }) : IOS_REST.team.options(args),
        default: (args) => {
            if (!forMacStore(args)) return IOS_REST.team.default(args)
            const teams = storeTeams({ signing: args.signing })
            return teams.length === 1 ? teams[0].value : undefined
        },
    },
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
    // What --signing unsigned says, which the builder takes. An unsigned build of iOS is for no
    // distribution yet, which build.js does not pass to it.
    unsigned: {
        description: 'Leave the build unsigned, as Xcode or Gradle makes it, to sign it later',
        type: 'boolean',
        default: true,
        ask: false,
        when: (args) =>
            signedWith('unsigned')(args) || (forIosDevice(args) && args.signing === 'unsigned'),
    },
    config: CONFIG_ARG,
    // The build number, which the stores take once for each app (see lib/build-number.js):
    // CFBundleVersion on iOS and macOS, versionCode on Android. Never asked, and empty by default, so the
    // builder takes build of the config, which is where it is changed; --build-number
    // overrides it, like in CI, which may count its own. Without either, the app keeps the one of
    // its native project. The command of the TUI goes without it, unlike the other defaults: a copy
    // of it would keep a number the config has left behind.
    'build-number': {
        badge: 'build',
        description:
            'Build number, greater for each upload to the store (CFBundleVersion, versionCode); by default build of uno.config.json',
        default: '',
        validate: (value) => value === '' || checkBuildNumber(value),
        ask: false,
        when: (args) => args.platform !== 'web',
    },
})
