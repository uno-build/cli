// The arguments uno build and uno run share: the signing of a device build and the config file.
// A device build is signed by Xcode, with the team of an account of Xcode, which is asked; or, on
// CI, with --identity or --identity-p12 and --profile, which are never asked.
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fail } from '../../../lib/args.js'
import { signingIdentities } from '../../credentials/apple.mjs'
import { xcodeTeams } from '../../run/teams.mjs'

function checkConfig(file) {
    const path = resolve(file)
    return existsSync(path) && statSync(path).isFile() ? true : `Config file not found: ${file}`
}

// Empty when there is none: --identity or the team is used then.
function checkP12(file) {
    if (!file) return true
    if (!existsSync(resolve(file))) return `Identity file not found: ${file}`
    return file.endsWith('.p12') ? true : `Not a .p12 file: ${file}`
}

// Empty when there is none: the one of uno credentials is used then.
function checkProfile(file) {
    if (!file) return true
    const path = resolve(file)
    if (!existsSync(path) || !statSync(path).isFile())
        return `Provisioning profile not found: ${file}`
    return file.endsWith('.mobileprovision') ? true : `Not a .mobileprovision file: ${file}`
}

// Empty when there is none: the team signs then. Else a valid identity of the keychain, by name
// or SHA-1, looked up only when one is given.
function checkIdentity(value) {
    if (!value) return true
    const found = signingIdentities().some(
        (identity) => identity.value === value || identity.aliases?.includes(value),
    )
    return found
        ? true
        : `Invalid identity: ${value} (options: ${signingIdentities()
              .map((identity) => identity.value)
              .join(', ')})`
}

// Looked up once: they are asked, checked and passed on.
let teams
function xcodeTeamList() {
    teams ??= xcodeTeams()
    if (teams.length === 0) {
        fail(
            'There is no Apple account in Xcode to sign the app for a device. Add one, a free one is enough, in Xcode → Settings → Accounts.',
        )
    }
    return teams
}

// The team of Xcode that signs a device build, for when signs(args) holds. Xcode signs with the
// account of the team: it creates the certificate and the profile, and registers the device of
// uno run, when they are missing.
export function teamArg(signs) {
    return {
        badge: 'team',
        description: 'Which team should sign it?',
        options: () =>
            xcodeTeamList().map((team) => ({
                value: team.id,
                label: team.name,
                hint: `(${team.id}${team.free ? ', free' : ''})`,
                aliases: [team.name],
            })),
        default: () => xcodeTeamList()[0].id,
        when: signs,
    }
}

// The id of the team given, which --team also takes by its name: DEVELOPMENT_TEAM is the id.
export function teamId(value) {
    return xcodeTeamList().find((team) => team.id === value || team.name === value)?.id ?? value
}

// The arguments of the signing of a device build, for when forDevice(args) holds.
export function signingArgs(forDevice) {
    const withIdentity = (args) => Boolean(args['identity-p12'] || args.identity || args.profile)
    return {
        // On a machine without an Apple account in Xcode, like a build server, the app is signed
        // with an identity and a provisioning profile that includes it, which "uno credentials"
        // makes. The identity is one of the keychain, or comes in a .p12, which "uno credentials"
        // leaves in ~/.uno/credentials/apple/identities; its password goes in
        // UNO_IDENTITY_PASSWORD, out of the command line. Never asked.
        'identity-p12': {
            description: 'For a device: a .p12 with the signing identity, instead of --team',
            default: () => process.env.UNO_IDENTITY_P12 ?? '',
            validate: checkP12,
            ask: false,
            when: forDevice,
        },
        identity: {
            description:
                'For a device: an identity of the keychain, by name or SHA-1, instead of --team',
            default: '',
            validate: checkIdentity,
            ask: false,
            when: (args) => forDevice(args) && !args['identity-p12'],
        },
        // Without it, the build uses the one "uno credentials" made for the app.
        profile: {
            description:
                'For a device with --identity: a provisioning profile, instead of the one of uno credentials',
            default: '',
            validate: checkProfile,
            ask: false,
            when: forDevice,
        },
        team: teamArg((args) => forDevice(args) && !withIdentity(args)),
    }
}

export const CONFIG_ARG = {
    badge: 'config',
    description: 'Config file with the build options',
    default: 'uno.config.json',
    validate: checkConfig,
    // Never asked: the project's own uno.config.json, unless --config names another.
    ask: false,
}

// Arguments as flags, without the ones left empty: a boolean one is its flag alone when true.
export function asFlags(args) {
    return Object.entries(args)
        .filter(([, value]) => value !== '' && value !== false)
        .flatMap(([name, value]) => (value === true ? [`--${name}`] : [`--${name}`, value]))
}
