// The arguments uno build and uno run share: the signing of a device build and the config file.
// A device build is signed in one of the ways of --signing, which is asked: by Xcode, with the team
// of an account of Xcode, a paid one for a distribution that is not development; with an identity of the keychain or of a .p12, and a
// provisioning profile, for a machine without an Apple account in Xcode, like CI; managed by
// uno, with an identity and a profile it keeps (see build/ios/credentials.mjs); or not at all, to
// sign it later, like a release build of Android, which only the command line offers.
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fail } from '../../../lib/args.js'
import {
    DISTRIBUTIONS,
    hasSavedP12Password,
    identityKind,
    p12Opens,
    p12Password,
    signingIdentities,
} from '../../../lib/apple.js'
import { savedCertificates } from '../../../lib/credentials.js'
import { xcodeTeams } from '../../run/teams.mjs'

function checkConfig(file) {
    const path = resolve(file)
    return existsSync(path) && statSync(path).isFile() ? true : `Config file not found: ${file}`
}

function checkP12(file) {
    if (!existsSync(resolve(file))) return `Identity file not found: ${file}`
    return file.endsWith('.p12') ? true : `Not a .p12 file: ${file}`
}

// Empty when there is none: the one uno keeps for the project is used then (see
// build/ios/credentials.mjs).
function checkProfile(file) {
    if (!file) return true
    const path = resolve(file)
    if (!existsSync(path) || !statSync(path).isFile())
        return `Provisioning profile not found: ${file}`
    return file.endsWith('.mobileprovision') ? true : `Not a .mobileprovision file: ${file}`
}

// Retry empty or incomplete results when the user returns from Xcode Settings.
let teams
function xcodeTeamList() {
    const found = teams ?? xcodeTeams()
    if (found.length && !found[0].lastSelected) teams = found
    return found
}

// A missing membership record does not mean a free team. For App Store and
// Ad hoc, let Xcode verify the remembered team's eligibility when signing.
function teamsFor(all, distribution) {
    const development = !distribution || distribution === 'app-development'
    if (!all.length || (distribution === 'enterprise' && all[0].lastSelected)) {
        fail(
            'Uno could not verify the signing teams in Xcode. Check your Apple account in Xcode → Settings → Accounts, then try again.',
        )
    }
    if (development) return all
    const eligible = all.filter((team) => team.free !== true)
    if (eligible.length === 0) {
        fail(
            `Only a paid team signs a build for ${distribution}, and Xcode has free ones only. Add the account of one in Xcode → Settings → Accounts.`,
        )
    }
    return eligible
}

// The team of Xcode that signs a device build, for when signs(args) holds. Xcode signs with the
// account of the team: it creates the certificate and the profile, and registers the device of
// uno run, when they are missing. A paid team for a distribution that is not development.
export function teamArg(signs, list = xcodeTeamList) {
    return {
        badge: 'team',
        description: 'Which team should sign it?',
        options: (args = {}) =>
            teamsFor(list(), args.distribution).map((team) => ({
                value: team.id,
                label: team.name ?? 'Last selected Xcode team',
                hint: `(${team.id}${team.free ? ', free' : ''})`,
                aliases: team.name ? [team.name] : [],
            })),
        default: (args = {}) => teamsFor(list(), args.distribution)[0].id,
        when: signs,
    }
}

// The id of the team given, which --team also takes by its name: DEVELOPMENT_TEAM is the id.
export function teamId(value) {
    return xcodeTeamList().find((team) => team.id === value || team.name === value)?.id ?? value
}

// How a device build is signed, without --signing: as the flags given say, unsigned, a .p12 or an
// identity of the keychain, so that the flags of CI need no --signing; else the team for
// development, which Xcode signs, and uno for the other distributions.
function signingFromFlags(args, given = {}) {
    if (given.unsigned) return 'unsigned'
    if (given['identity-p12'] || process.env.UNO_IDENTITY_P12) return 'p12'
    if (given.identity || given.profile) return 'keychain'
    return !args.distribution || args.distribution === 'app-development' ? 'team' : 'managed'
}

// The identities of the keychain that sign the distribution given, or all of them when it is not
// given or none is of its kind, so that the error lists what there is.
function identitiesFor(distribution) {
    const kind = DISTRIBUTIONS[distribution]?.identity
    const all = signingIdentities()
    const fitting = all.filter(
        (identity) => identityKind(identity.label ?? identity.value) === kind,
    )
    return fitting.length > 0 ? fitting : all
}

// The arguments of the signing of a device build, for when forDevice(args) holds: how it is
// signed, and then the team, or the identity and the provisioning profile.
export function signingArgs(forDevice) {
    const signedWith =
        (...ways) =>
        (args) =>
            forDevice(args) && ways.includes(args.signing)
    const byUno = signedWith('keychain', 'p12', 'managed')
    return {
        signing: {
            badge: 'signing',
            description: 'How should it be signed?',
            options: [
                {
                    value: 'managed',
                    label: 'Project credentials',
                    hint: '(the profile of the project and a certificate uno keeps)',
                },
                {
                    value: 'team',
                    label: 'Xcode team',
                    hint: '(an account of Xcode signs it, and makes what it needs)',
                },
                {
                    value: 'keychain',
                    label: 'Identity of the keychain',
                    hint: '(and a provisioning profile)',
                },
                { value: 'p12', label: '.p12 file', hint: '(and a provisioning profile)' },
                { value: 'unsigned', label: 'Unsigned', hint: '(to sign it later)' },
            ],
            default: (args, given) => signingFromFlags(args, given),
            when: forDevice,
        },
        team: teamArg(signedWith('team')),
        // The identity comes in a .p12, whose password goes in UNO_IDENTITY_PASSWORD, out of the
        // command line, or in a .password file next to it.
        'identity-p12': {
            badge: 'p12',
            description: 'Which .p12 has the signing identity?',
            placeholder: 'secret/distribution.p12, or drop it here',
            path: true,
            default: () => process.env.UNO_IDENTITY_P12 ?? '',
            required: true,
            validate: checkP12,
            when: signedWith('p12'),
        },
        // The identities of the kind the distribution takes: Apple Development for development,
        // Apple Distribution for the rest.
        identity: {
            badge: 'identity',
            description: 'Which identity of the keychain should sign it?',
            options: (args) => identitiesFor(args.distribution),
            default: (args) => identitiesFor(args.distribution)[0].value,
            when: signedWith('keychain'),
        },
        // Empty, the build uses the one uno keeps for the project, in ~/.uno/credentials.
        // Not asked for the project credentials, which are that one: --profile still takes another.
        profile: {
            badge: 'profile',
            description: 'Which provisioning profile? Empty for the one uno keeps',
            placeholder: 'secret/App.mobileprovision, or drop it here',
            path: true,
            default: '',
            validate: checkProfile,
            ask: (args) => args.signing !== 'managed',
            when: byUno,
        },
        // Which certificate uno keeps signs a build of the project credentials, by its id, as
        // uno credentials lists it; empty for the one the profile includes. Only the TUI asks it,
        // with the certificates there are as options (see tui/lib/build.js).
        certificate: {
            badge: 'certificate',
            description: 'Which certificate that uno keeps? Empty for the one the profile includes',
            default: '',
            ask: false,
            validate: (id) =>
                !id ||
                savedCertificates().some((certificate) => certificate.id === id) ||
                `Not a certificate that uno keeps: ${id}`,
            when: signedWith('managed'),
        },
    }
}

// The password of the .p12, which only the TUI asks, after it, and passes in UNO_IDENTITY_PASSWORD:
// it is never a flag, so that it is in no command line. Asked only when the saved one, if any,
// does not open it, and checked against it when it can be.
export const P12_PASSWORD_ARG = {
    badge: 'password',
    description: 'What is the password of the .p12?',
    default: '',
    secret: true,
    ask: (args) => {
        const p12_path = resolve(args['identity-p12'])
        const opens = p12Opens(p12_path, p12Password(p12_path))
        return opens === undefined ? !hasSavedP12Password(p12_path) : !opens
    },
    validate: (value, args) =>
        p12Opens(resolve(args['identity-p12']), value) === false
            ? `Wrong password for ${args['identity-p12']}`
            : true,
    when: (args) => Boolean(args['identity-p12']),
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
