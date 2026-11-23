// The questions of uno build: the platform, where an iOS build runs, how a device build is signed, whether an
// Android build is a release one, and the config.
// commands/build.js asks them on the command line, and the TUI in a dialog of its own, so both
// ask the same.
import { defineArgs } from '../../lib/args.js'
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
    ...signingArgs((args) => args.target === 'device'),
    // A release APK of Android, unsigned, instead of the debug one.
    release: {
        badge: 'variant',
        description: 'For Android: an unsigned release APK instead of a debug one',
        type: 'boolean',
        options: [
            { value: false, label: 'Debug', hint: '(debug APK, installs on any device)' },
            { value: true, label: 'Release', hint: '(unsigned APK, to sign before installing)' },
        ],
        default: false,
        when: (args) => args.platform === 'android',
    },
    config: CONFIG_ARG,
})
