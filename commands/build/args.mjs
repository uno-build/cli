// The questions of uno build: the platform; for iOS where it runs, its configuration, how a device build is
// distributed and signed; for Android whether it is a release one, its format and its keystore; and the config.
// commands/build.js asks them on the command line, and the TUI in a dialog of its own, so both
// ask the same.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineArgs } from '../../lib/args.js'
import { keystoreOpens, keystorePassword } from './android/sign.mjs'
import { CONFIG_ARG, signingArgs } from './ios/args.mjs'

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
    target: {
        badge: 'target',
        description: 'Where should it run?',
        options: [
            { value: 'simulator', label: 'Simulator' },
            { value: 'device', label: 'Device' },
        ],
        default: 'simulator',
        when: (args) => args.platform === 'ios',
    },
    configuration: {
        badge: 'mode',
        description: 'Which configuration?',
        options: [
            { value: 'release', label: 'Release', hint: '(optimized, without debug symbols)' },
            { value: 'debug', label: 'Debug', hint: '(to debug the native code)' },
        ],
        default: 'release',
        when: (args) => args.platform === 'ios',
    },
    // What the profile of a device build lets: development and ad hoc install on the devices
    // registered in the team, App Store goes to TestFlight and the store, enterprise installs
    // anywhere, for an Enterprise team.
    distribution: {
        badge: 'for',
        description: 'How will it be distributed?',
        options: [
            {
                value: 'development',
                label: 'Development',
                hint: '(devices of the team, debuggable)',
            },
            { value: 'ad-hoc', label: 'Ad hoc', hint: '(devices registered in the team)' },
            { value: 'app-store', label: 'App Store', hint: '(TestFlight and the store)' },
            { value: 'enterprise', label: 'Enterprise', hint: '(any device, Enterprise teams)' },
        ],
        default: 'development',
        when: (args) => args.platform === 'ios' && args.target === 'device',
    },
    ...signingArgs((args) => args.target === 'device'),
    // A release build of Android instead of the debug one, signed with the key of --keystore or
    // the upload key uno keeps for the app, which it makes the first time.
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
            { value: 'apk', label: 'APK', hint: '(installs on a device as it is)' },
            { value: 'aab', label: 'AAB', hint: '(the bundle Google Play takes)' },
        ],
        default: 'apk',
        when: (args) => args.platform === 'android' && args.release,
    },
    keystore: {
        badge: 'keystore',
        description: 'Which keystore signs it? Empty for the upload key uno keeps, or makes',
        placeholder: 'keys/upload.jks, or drop it here',
        path: true,
        default: () => process.env.UNO_KEYSTORE ?? '',
        validate: (file) => !file || existsSync(resolve(file)) || `Keystore not found: ${file}`,
        when: (args) => args.platform === 'android' && args.release,
    },
    // Never asked: the only key of the keystore, unless it has several.
    'keystore-alias': {
        description: 'For Android: the key of the keystore, when it has several',
        default: '',
        ask: false,
        when: (args) => args.platform === 'android' && args.release && Boolean(args.keystore),
    },
    unsigned: {
        description: 'For Android: leave the release build unsigned, as Gradle makes it',
        type: 'boolean',
        default: false,
        ask: false,
        when: (args) => args.platform === 'android' && args.release && !args.keystore,
    },
    config: CONFIG_ARG,
})

// The password of the keystore, which only the TUI asks, after it, and passes in
// UNO_KEYSTORE_PASSWORD, out of the command line. Asked only when the saved one, if any, does not
// open it, and checked against it.
export const KEYSTORE_PASSWORD_ARG = {
    badge: 'password',
    description: 'What is the password of the keystore?',
    default: '',
    secret: true,
    ask: (args) =>
        keystoreOpens(resolve(args.keystore), keystorePassword(resolve(args.keystore))) !== true,
    validate: (value, args) =>
        keystoreOpens(resolve(args.keystore), value) === false
            ? `Wrong password for ${args.keystore}`
            : true,
    when: (args) => Boolean(args.keystore),
}
