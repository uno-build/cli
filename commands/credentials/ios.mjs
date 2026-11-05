// The credentials of iOS, kept in ~/.uno/credentials/apple. "uno credentials ios" runs it
// through commands/credentials.js, which passes its gutter in UNO_GUTTER.
//
//   --action identity   Creates a signing identity of --type development or distribution, with
//                       the App Store Connect key, and adds it to the keychain and to a .p12.
//   --action profile    Creates the development profile of the app of the project, or of
//                       --bundle-id, with the development certificates and the devices of the
//                       team, registering the bundle id when the team does not have it.
//   --action revoke     Revokes an identity of the team in Apple, picked from a list or given
//                       with --identity (its certificate id, SHA-1 or name), and removes it from
//                       here. Asks to confirm, or takes --confirm yes.
//   --action forget     Forgets the saved App Store Connect key, here only. Asks to confirm, or
//                       takes --confirm yes.
//
// Usage: node commands/credentials/ios.mjs --action identity|profile|revoke|forget
//            [--type development|distribution] [--identity <id|sha1|name>] [--confirm yes]
//            [--asc-key-id <id> --asc-issuer-id <id> --asc-key <file.p8>]
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { fail, run } from '../../lib/args.js'
import { Cancelled, select, text } from '../../lib/prompt.js'
import { spinner } from '../../lib/spinner.js'
import { badge, colorize, colors, row, success } from '../../lib/style.js'
import {
    createDevelopmentProfile,
    createIdentity,
    forgetCredentials,
    hasSavedKey,
    IDENTITY_TYPES,
    listIdentities,
    revokeIdentity,
    savedCredentials,
    savedKeyId,
} from './apple.mjs'

const USAGE =
    'Usage: node commands/credentials/ios.mjs --action identity|profile|revoke|forget [--type development|distribution] [--bundle-id <id>] [--identity <id|sha1|name>] [--confirm yes] [--asc-key-id <id> --asc-issuer-id <id> --asc-key <file.p8>]'
const ACTIONS = {
    identity: identityAction,
    profile: profileAction,
    revoke: revokeAction,
    forget: forgetAction,
}
// Where the bundle id of the app is, in the project.
const INFO_PLIST = 'platforms/ios/Info.plist'

// A path under the home directory as ~/…, shorter to read.
function homePath(file) {
    const home = homedir()
    return file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file
}

// The key of App Store Connect: the flags, or else the saved one.
function credentials(options) {
    const saved = savedCredentials() ?? {}
    const key = {
        keyId: options['asc-key-id'] ?? saved.keyId,
        issuerId: options['asc-issuer-id'] ?? saved.issuerId,
        keyPath: options['asc-key'] ?? saved.keyPath,
    }
    if (Object.values(key).some((value) => !value)) {
        fail('This needs the App Store Connect key: --asc-key-id, --asc-issuer-id and --asc-key.')
    }
    return key
}

// Asks with a select, as the questions of credentials.js do. Without a terminal it fails, naming
// the flag that answers it.
async function choose(flag, question) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        fail(`There is no terminal to ask ${flag}. Pass it as a flag.`)
    }
    try {
        return await select({ ...question, input: process.stdin, output: process.stdout })
    } catch (error) {
        if (error instanceof Cancelled) fail('Cancelled')
        throw error
    }
}

async function identityAction(options) {
    const type = options.type ?? 'development'
    if (!(type in IDENTITY_TYPES)) {
        fail(`Invalid type: ${type} (options: ${Object.keys(IDENTITY_TYPES).join(', ')})`)
    }
    const { hash, name, p12, key } = await createIdentity(type, credentials(options), { spinner })
    console.log(`\n${badge('key', 'done', key.keyId)}`)
    const note = key.copied ? 'saved' : 'already saved'
    console.log(row(colorize(`${homePath(key.keyPath)}   (${note})`, colors.dim)))
    console.log(`\n${badge('identity', 'done', name)}`)
    console.log(row(colorize(`${hash}   (in the keychain)`, colors.dim)))
    console.log(row(colorize(`${homePath(p12)}   (for other machines)`, colors.dim)))
}

// Where the key of an identity is, as far as this Mac can tell.
function whereIs(identity) {
    if (identity.onThisMac) return 'can sign on this Mac'
    if (identity.inP12) return 'in a .p12 here'
    return 'no key on this Mac'
}

// Lists the identities of the team in Apple, including the ones whose key is on no Mac, which can
// no longer sign anything, so they can be revoked too.
async function revokeAction(options) {
    const key = credentials(options)
    const identities = await spinner('Reading the identities in Apple', () => listIdentities(key))
    if (identities.length === 0) fail('The team has no signing identity in Apple.')

    let identity
    if (options.identity) {
        const given = options.identity
        const matches = identities.filter((candidate) =>
            [candidate.id, candidate.hash, candidate.name].includes(given),
        )
        if (matches.length === 0) {
            fail(
                `No identity of the team is ${given}. They are:\n${identities.map((candidate) => `${candidate.id}  ${candidate.name}`).join('\n')}`,
            )
        }
        if (matches.length > 1) fail(`More than one identity is ${given}: pass its id instead.`)
        identity = matches[0]
    } else {
        console.log()
        const id = await choose('--identity', {
            message: 'Which identity should we revoke?',
            badge: 'identity',
            options: identities.map((candidate) => ({
                value: candidate.id,
                label: candidate.name,
                hint: `(${candidate.id}, ${whereIs(candidate)}, expires ${candidate.expires})`,
            })),
        })
        identity = identities.find((candidate) => candidate.id === id)
    }

    // Revoking cannot be undone: apps signed with it stop installing, and the profiles with it
    // stop being valid.
    if (options.confirm !== 'yes') {
        const answer = await choose('--confirm yes', {
            message: `Revoke ${identity.name}? Apps signed with it will stop installing.`,
            badge: 'confirm',
            options: [
                { value: 'no', label: 'No' },
                { value: 'yes', label: 'Yes, revoke it' },
            ],
            initial: 'no',
        })
        // Not a failure: the user chose not to.
        if (answer !== 'yes') return { done: false, message: 'Nothing was revoked.' }
    }

    console.log()
    await revokeIdentity(key, identity, { spinner })
    console.log(`\n${badge('identity', 'done', identity.name)}`)
    console.log(row(colorize(`${identity.hash}   (revoked)`, colors.dim)))
}

// A key of the Info.plist of the project, or undefined.
function infoPlist(key) {
    if (!existsSync(INFO_PLIST)) return undefined
    const result = spawnSync('plutil', ['-extract', key, 'raw', INFO_PLIST], { encoding: 'utf8' })
    return result.status === 0 ? result.stdout.trim() : undefined
}

// The bundle id of the app: --bundle-id, or else the one of the Info.plist of the project.
function bundleId(options) {
    if (options['bundle-id']) return options['bundle-id']
    const bundle_id = infoPlist('CFBundleIdentifier')
    if (!bundle_id) {
        fail(`No CFBundleIdentifier in ${INFO_PLIST}: run it in the project, or pass --bundle-id.`)
    }
    return bundle_id
}

// A bundle id to offer instead of a taken one, with the same last part: in the reverse domain of
// the email of git when it is one of its own, or else under its user, or under the user of macOS
// without git. en@josema.es → es.josema.app, en@gmail.com → com.en.app, macOS user en → com.en.app.
const MAIL_SERVICES =
    /^(gmail|googlemail|outlook|hotmail|live|msn|icloud|me|mac|yahoo|ymail|proton|protonmail|aol|gmx)\./i
function suggestBundleId(taken) {
    const clean = (part) => part.toLowerCase().replace(/[^a-z0-9-]/g, '')
    const app = clean(taken.split('.').pop()) || 'app'
    const email = spawnSync('git', ['config', 'user.email'], { encoding: 'utf8' }).stdout?.trim()
    const [address, domain] = email?.includes('@') ? email.split('@') : []
    // The addresses that hide the email, like 1819888+josema@users.noreply.github.com, are a
    // service too, with the user after the +.
    const hidden = /noreply/i.test(domain ?? '')
    const user = hidden ? address.split('+').pop() : address
    const prefix =
        domain && !hidden && !MAIL_SERVICES.test(domain)
            ? domain.split('.').reverse().map(clean).filter(Boolean).join('.')
            : `com.${clean(user ?? userInfo().username) || 'me'}`
    const suggestion = `${prefix}.${app}`
    return suggestion === taken ? `${suggestion}2` : suggestion
}

// Asks for another bundle id when the one of the app is taken in Apple.
async function askBundleId(taken, message) {
    console.log(row(colorize(message, colors.dim)))
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        fail(`${message} Pass another one with --bundle-id.`)
    }
    console.log()
    try {
        const answer = await text({
            message: 'Which bundle id should the app use?',
            badge: 'bundle id',
            initial: suggestBundleId(taken),
            validate: (value) =>
                /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(value.trim()) ||
                'A bundle id is like com.example.app: letters, digits and hyphens, with dots',
            input: process.stdin,
            output: process.stdout,
        })
        console.log()
        return answer.trim()
    } catch (error) {
        if (error instanceof Cancelled) fail('Cancelled')
        throw error
    }
}

// When the bundle id of the project is taken, another one is asked, and the Info.plist of the
// project is updated to it, so the build uses the one the profile is for.
async function profileAction(options) {
    const profile = await createDevelopmentProfile(credentials(options), bundleId(options), {
        spinner,
        appName: infoPlist('CFBundleDisplayName') ?? infoPlist('CFBundleName'),
        onTaken: askBundleId,
    })
    if (!options['bundle-id'] && profile.bundleId !== infoPlist('CFBundleIdentifier')) {
        const result = spawnSync(
            'plutil',
            ['-replace', 'CFBundleIdentifier', '-string', profile.bundleId, INFO_PLIST],
            { encoding: 'utf8' },
        )
        if (result.status !== 0) fail(`Could not update ${INFO_PLIST}: ${result.stderr.trim()}`)
        console.log(success(`CFBundleIdentifier is ${profile.bundleId} in ${INFO_PLIST}`))
    }
    console.log(`\n${badge('profile', 'done', homePath(profile.path))}`)
    const certificates = `${profile.certificates} certificate${profile.certificates === 1 ? '' : 's'}`
    const devices = `${profile.devices} device${profile.devices === 1 ? '' : 's'}`
    console.log(
        row(colorize(`${certificates}, ${devices}, expires ${profile.expires}`, colors.dim)),
    )
}

// Asks to confirm, as revoking does: the key is asked again the next time one is needed.
async function forgetAction(options) {
    if (!hasSavedKey()) return { done: false, message: 'There is no saved App Store Connect key.' }
    const key_id = savedKeyId() ?? 'App Store Connect key'
    if (options.confirm !== 'yes') {
        const answer = await choose('--confirm yes', {
            message: `Forget the App Store Connect key ${key_id}? It stays valid in App Store Connect until it is revoked there.`,
            badge: 'confirm',
            options: [
                { value: 'no', label: 'No' },
                { value: 'yes', label: 'Yes, forget it' },
            ],
            initial: 'no',
        })
        if (answer !== 'yes') return { done: false, message: 'Nothing was forgotten.' }
        console.log()
    }
    await forgetCredentials()
    console.log(badge('key', 'done', key_id))
    console.log(row(colorize('forgotten here', colors.dim)))
    // The API cannot revoke keys: only App Store Connect can.
    console.log(
        row(
            colorize(
                'To revoke it: App Store Connect → Users and Access → Integrations → Team Keys',
                colors.dim,
            ),
        ),
    )
}

async function main() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                action: { type: 'string' },
                type: { type: 'string' },
                identity: { type: 'string' },
                confirm: { type: 'string' },
                'bundle-id': { type: 'string' },
                'asc-key-id': { type: 'string' },
                'asc-issuer-id': { type: 'string' },
                'asc-key': { type: 'string' },
            },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
    const action = ACTIONS[options.action]
    if (!action)
        fail(
            `Invalid action: ${options.action} (options: ${Object.keys(ACTIONS).join(', ')})\n${USAGE}`,
        )
    if (process.platform !== 'darwin') fail('The credentials of iOS need macOS.')

    // An action returns { done: false, message } when there was nothing to do.
    const start = performance.now()
    const result = await action(options)
    if (result?.done === false) {
        console.log(`${row(result.message)}\n`)
        return
    }
    console.log(`\n${success(`Completed in ${Math.round(performance.now() - start)} ms`)}\n`)
}

run(main)
