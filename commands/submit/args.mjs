// The questions of uno submit: the platform, whether to upload or to list what is uploaded, the file to upload and,
// on iOS, whether to wait for the store to process it, or on Android the track it goes to, the app whose builds to
// list, and the key that does it. commands/submit.js reads them as flags,
// and the TUI passes them from the tab of Submit (see tui/components/SubmitTable.jsx).
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineArgs } from '../../lib/args.js'
import { projectBundleId, projectIpa } from '../../lib/apple.js'
import { savedApiKeys, savedServiceAccountKeys } from '../../lib/credentials.js'
import { projectAab, projectPackageName } from '../../lib/google.js'

const ios = (args) => args.platform === 'ios'
const android = (args) => args.platform === 'android'

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform?',
        options: [
            { value: 'ios', label: 'iOS', hint: '(an .ipa to App Store Connect, for TestFlight)' },
            { value: 'android', label: 'Android', hint: '(an .aab to Google Play)' },
        ],
    },
    // Upload a build, the default, or list the builds that the store has of the app, the newest first.
    action: {
        badge: 'do',
        description: 'What should we do?',
        options: [
            { value: 'upload', label: 'Upload', hint: '(a build to the store)' },
            { value: 'list', label: 'List', hint: '(the builds the store has)' },
        ],
        default: 'upload',
    },
    // The build, by default the one uno build makes of the project for the store: an .ipa for the App Store, or a
    // signed .aab.
    file: {
        badge: 'file',
        description: 'Which file? By default the one uno build makes for the store, an .ipa or an .aab',
        placeholder: (args) => (android(args) ? 'dist/build/android/my-game.aab' : 'dist/build/ios/App.ipa'),
        path: true,
        required: true,
        default: (args) => (android(args) ? projectAab() : projectIpa()) ?? '',
        // parseFlags checks a flag before the arguments above it are known, and resolveArgs with them: either file
        // holds while the platform is not known.
        validate: (file, args) => {
            if (!existsSync(resolve(file)) || !statSync(resolve(file)).isFile()) return `File not found: ${file}`
            const extensions = args.platform ? [android(args) ? '.aab' : '.ipa'] : ['.ipa', '.aab']
            return extensions.some((extension) => file.endsWith(extension)) || `Not an ${extensions.join(' or ')} file: ${file}`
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
    // The app in Google Play whose releases to list, or which the .aab is of, by its package name, by default the
    // applicationId of the Android project of the folder.
    package: {
        badge: 'app',
        description: 'Of which app? Its package name, by default the one of the project',
        placeholder: 'com.example.game',
        required: true,
        default: () => projectPackageName() ?? '',
        when: android,
    },
    // The track of Google Play that the .aab goes to, as the API names it: internal testing, the default, which its
    // testers get in minutes, closed testing, open testing or production.
    track: {
        badge: 'track',
        description: 'To which track of Google Play?',
        options: [
            { value: 'internal', label: 'Internal testing', hint: '(its testers get it in minutes)' },
            { value: 'alpha', label: 'Closed testing', hint: '(the testers of its lists)' },
            { value: 'beta', label: 'Open testing', hint: '(anyone who joins)' },
            { value: 'production', label: 'Production', hint: '(everyone, once reviewed)' },
        ],
        default: 'internal',
        when: (args) => android(args) && args.action === 'upload',
    },
    // What the release of the track is: completed, the default, for all of its users; inProgress, a staged rollout,
    // for the share of them of rollout; or a draft, which the Play Console sends, as for an app never published, which
    // Google Play takes only drafts of.
    status: {
        badge: 'status',
        description: 'Release it to everyone, roll it out to some, or leave it as a draft?',
        options: [
            { value: 'completed', label: 'Release', hint: '(to all the users of the track)' },
            { value: 'inProgress', label: 'Roll out', hint: '(to a share of them, which the Play Console raises)' },
            { value: 'draft', label: 'Draft', hint: '(sent from the Play Console)' },
        ],
        default: 'completed',
        ask: false,
        when: (args) => android(args) && args.action === 'upload',
    },
    // The share of the users of the track that a staged rollout reaches first, as a fraction, like 0.1 for 10%.
    rollout: {
        badge: 'rollout',
        description: 'To what share of its users? A fraction, like 0.1 for 10%',
        placeholder: '0.1',
        required: true,
        validate: (value) => {
            const fraction = Number(value)
            return (
                (value.trim() !== '' && fraction > 0 && fraction < 1) ||
                `The rollout is a fraction of the users, more than 0 and less than 1, like 0.1 for 10%: not ${value}`
            )
        },
        when: (args) => android(args) && args.action === 'upload' && args.status === 'inProgress',
    },
    // The key that lists them or uploads it, by the email of its service account: by default the first whose service
    // account sees the app.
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
        when: (args) => ios(args) && args.action === 'upload',
    },
})
