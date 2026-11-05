// Manages the credentials an app is signed with, for the platform given: for iOS, the signing
// identities of Apple. Each platform is a script of its own in credentials/, which this one runs
// with the arguments as flags. They are kept in ~/.uno/credentials; "uno build" uses them.
// "uno credentials --help" lists the options, generated from ARGS.
//
// Usage: uno credentials [ios] [--action identity|profile|revoke|forget]
//                        [--type development|distribution] [--bundle-id <id>]
//                        [--identity <id|sha1|name>] [--confirm yes]
//                        [--asc-issuer-id <id> --asc-key-id <id> --asc-key <file.p8>] [--auto]
import { spawnSync } from 'node:child_process'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    defineArgs,
    fail,
    firstAsFlag,
    parseFlags,
    resolveQuestions,
    run,
    wasAsked,
} from '../lib/args.js'
import { spinner } from '../lib/spinner.js'
import { gutterEnv, section } from '../lib/style.js'
import {
    checkCredentials,
    checkKey,
    defaultCredentials,
    findKey,
    hasSavedKey,
    savedCredentials,
} from './credentials/apple.mjs'

const PLATFORMS = join(dirname(fileURLToPath(import.meta.url)), 'credentials')

// The actions that call the App Store Connect API, and so need its key.
const API_ACTIONS = new Set(['identity', 'profile', 'revoke'])
const needsKey = (args) => API_ACTIONS.has(args.action)

// Whether the key needs its key id and .p8 asked: not when it is saved, nor when the .p8 in
// ./secret, with the key id in its name, works with the issuer id just given. Checked once
// for each issuer id, with a spinner, as it asks Apple.
const checks = new Map()
function asksKey(args) {
    if (savedCredentials()) return false
    const found = findKey()
    if (!found?.keyId) return true
    const issuerId = args['asc-issuer-id']
    if (!checks.has(issuerId)) {
        const label = `Checking ${relative(process.cwd(), found.keyPath)}`
        const check = spinner(label, async () => {
            if (!(await checkCredentials({ ...found, issuerId }))) throw new Error(label)
        })
        checks.set(
            issuerId,
            check.then(
                () => false,
                () => true,
            ),
        )
    }
    return checks.get(issuerId)
}

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform are the credentials for?',
        options: [{ value: 'ios', label: 'iOS' }],
        default: 'ios',
    },
    action: {
        badge: 'action',
        description: 'What should we do?',
        options: [
            { value: 'identity', label: 'Create an identity' },
            { value: 'profile', label: 'Create a provisioning profile' },
            { value: 'revoke', label: 'Revoke an identity' },
            // Only with a key saved, as there is nothing to forget without one.
            { value: 'forget', label: 'Forget the App Store Connect key', when: hasSavedKey },
        ],
        default: 'identity',
        when: (args) => args.platform === 'ios',
    },
    type: {
        badge: 'type',
        description: 'Which identity?',
        options: [
            {
                value: 'development',
                label: 'Apple Development',
                hint: '(to run on your devices)',
            },
            {
                value: 'distribution',
                label: 'Apple Distribution',
                hint: '(for the App Store and TestFlight)',
            },
        ],
        default: 'development',
        when: (args) => args.action === 'identity',
    },
    // Which identity to revoke, and the answer to "Revoke it?" or "Forget it?". Never asked here:
    // the identities come from Apple, so the platform lists them, and asks both when they are not
    // given.
    // The app of the profile: the one of platforms/ios/Info.plist, unless this names another.
    'bundle-id': {
        description: 'With --action profile: the bundle id, instead of the one of the project',
        default: '',
        ask: false,
        when: (args) => args.action === 'profile',
    },
    identity: {
        description: 'With --action revoke: the identity, as its certificate id, SHA-1 or name',
        default: '',
        ask: false,
        when: (args) => args.action === 'revoke',
    },
    confirm: {
        description: 'With --action revoke or forget: yes, to do it without asking',
        default: '',
        validate: (value) => ['', 'yes'].includes(value) || 'confirm only takes yes',
        ask: false,
        when: (args) => ['revoke', 'forget'].includes(args.action),
    },
    // The key of the App Store Connect API, made by the user in App Store Connect. It is asked
    // until it is saved, the first time Apple takes it; then it is the default and is not asked,
    // and a flag still takes another one. The key id and the .p8 are not asked either when the
    // .p8 in ./secret works (see asksKey); when it does not, it is their default.
    'asc-issuer-id': {
        badge: 'issuer id',
        description: 'App Store Connect issuer id',
        placeholder: '69a6de8f-0000-0000-0000-000000000000',
        default: () => defaultCredentials().issuerId,
        validate: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        ask: () => !savedCredentials(),
        when: needsKey,
    },
    'asc-key-id': {
        badge: 'key id',
        description: 'App Store Connect key id',
        placeholder: 'ABC123DEFG',
        default: () => defaultCredentials().keyId,
        validate: /^[A-Z0-9]{10}$/,
        ask: asksKey,
        when: needsKey,
    },
    'asc-key': {
        badge: 'key',
        description: 'App Store Connect key (.p8)',
        placeholder: '~/AuthKey_ABC123DEFG.p8',
        default: () => defaultCredentials().keyPath,
        validate: checkKey,
        ask: asksKey,
        when: needsKey,
    },
})

async function main() {
    const flags = parseFlags(ARGS, {
        description: 'Manages the credentials the app is signed with, kept in ~/.uno/credentials.',
        argv: firstAsFlag(process.argv.slice(2), 'platform'),
    })
    console.log(`${section('Credentials...')}\n`)
    const args = await resolveQuestions(ARGS, flags, { printCommand: false })
    if (wasAsked(args)) console.log()

    // The platform prints its steps in this gutter, so they line up with the questions.
    const { platform, ...rest } = args
    const script_args = Object.entries(rest)
        .filter(([, value]) => value !== '')
        .flatMap(([name, value]) => [`--${name}`, value])
    const result = spawnSync(
        process.execPath,
        [join(PLATFORMS, `${platform}.mjs`), ...script_args],
        {
            stdio: 'inherit',
            env: gutterEnv(),
        },
    )
    if (result.status !== 0) fail(`The ${platform} credentials failed.`)
}

run(main)
