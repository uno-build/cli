// The questions of uno submit: the platform, whether to upload or to list what is uploaded, the file to upload and
// whether to wait for the store to process it, or the app whose builds to list, and the key that does it. commands/submit.js reads them as flags,
// and the TUI passes them from the tab of Submit (see tui/components/SubmitTable.jsx).
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineArgs } from '../../lib/args.js'
import { projectBundleId, projectIpa } from '../../lib/apple.js'
import { savedApiKeys, savedServiceAccountKeys } from '../../lib/credentials.js'
import { projectPackageName } from '../../lib/google.js'

// For an option: parseFlags checks a flag before the arguments above it are known, and resolveArgs with them, so it
// holds while the platform is not known.
const onPlatform = (platform) => (args) => !args.platform || args.platform === platform
const ios = (args) => args.platform === 'ios'
const android = (args) => args.platform === 'android'

export const ARGS = defineArgs({
    // Android only lists for now: it will upload its .aab to Google Play with the key of a service account.
    platform: {
        badge: 'platform',
        description: 'Which platform?',
        options: [
            { value: 'ios', label: 'iOS', hint: '(an .ipa to App Store Connect, for TestFlight)' },
            { value: 'android', label: 'Android', hint: '(Google Play, whose releases it lists)' },
        ],
    },
    // Upload a build, or list the builds that the store has of the app, the newest first. Upload, the default, only on
    // iOS for now.
    action: {
        badge: 'do',
        description: 'What should we do?',
        options: [
            { value: 'upload', label: 'Upload', hint: '(a build to the store)', when: onPlatform('ios') },
            { value: 'list', label: 'List', hint: '(the builds the store has)' },
        ],
        default: (args) => (ios(args) ? 'upload' : undefined),
    },
    // The .ipa, by default the one uno build makes of the project for the App Store.
    file: {
        badge: 'file',
        description: 'Which .ipa? By default the one uno build makes for the App Store',
        placeholder: 'dist/build/ios/App.ipa',
        path: true,
        required: true,
        default: () => projectIpa() ?? '',
        validate: (file) => {
            if (!existsSync(resolve(file)) || !statSync(resolve(file)).isFile()) return `File not found: ${file}`
            return file.endsWith('.ipa') || `Not an .ipa file: ${file}`
        },
        when: (args) => args.action === 'upload',
    },
    // The app whose builds to list, by its bundle id, by default the one of the Xcode project of the folder.
    'bundle-id': {
        badge: 'app',
        description: 'Of which app? Its bundle id, by default the one of the project',
        placeholder: 'com.example.game',
        required: true,
        default: () => projectBundleId() ?? '',
        when: (args) => ios(args) && args.action === 'list',
    },
    // The app whose releases to list in Google Play, by its package name, by default the applicationId of the Android
    // project of the folder.
    package: {
        badge: 'app',
        description: 'Of which app? Its package name, by default the one of the project',
        placeholder: 'com.example.game',
        required: true,
        default: () => projectPackageName() ?? '',
        when: (args) => android(args) && args.action === 'list',
    },
    // The key that lists them, by the email of its service account: by default the first whose service account sees
    // the app.
    'service-account': {
        badge: 'key',
        description: 'With the key of which service account? By default the first one that sees the app',
        default: '',
        ask: false,
        validate: (value) =>
            !value ||
            savedServiceAccountKeys().some((key) => key.email === value) ||
            `uno keeps no key of the service account ${value}: --type service-account-key --action list gives the ones it keeps.`,
        when: android,
    },
    // The team key that uploads it, by the issuer id of its team: by default the one of the team of the .ipa; or that
    // lists the builds, by default the first one whose team has the app.
    'issuer-id': {
        badge: 'team',
        description: 'With the key of which team? By default the one of the team of the .ipa, or of the app',
        default: '',
        ask: false,
        validate: (value) =>
            !value ||
            savedApiKeys().some((key) => key.issuerId === value) ||
            `uno keeps no App Store Connect API key of the team ${value}: --type api-key --action list gives the ones it keeps.`,
        when: ios,
    },
    // Whether to wait until Apple has processed the build, which takes from minutes to half an hour, following it.
    wait: {
        description: 'Wait until Apple has processed it and it is in TestFlight',
        type: 'boolean',
        default: false,
        ask: false,
        when: (args) => args.action === 'upload',
    },
})
