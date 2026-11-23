// The arguments uno build and uno run share: the signing of a device build and the config file.
// A device build is signed in one of the ways of --signing, which is asked: by Xcode, with the team
// of an account of Xcode, for development; with an identity of the keychain or of a .p12, and a
// provisioning profile, for a machine without an Apple account in Xcode, like CI; or managed by
// uno, with an identity and a profile it keeps, or makes with a key of App Store Connect (see
// build/ios/credentials.mjs).
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fail } from '../../../lib/args.js'
import {
    DISTRIBUTIONS,
    hasSavedP12Password,
    identityKind,
    p12Opens,
    p12Password,
    profilePath,
    projectBundleId,
    savedAscKey,
    signingIdentities,
} from '../../../lib/apple.js'
import { xcodeTeams } from '../../run/teams.mjs'

function checkConfig(file) {
    const path = resolve(file)
    return existsSync(path) && statSync(path).isFile() ? true : `Config file not found: ${file}`
}

function checkP12(file) {
    if (!existsSync(resolve(file))) return `Identity file not found: ${file}`
    return file.endsWith('.p12') ? true : `Not a .p12 file: ${file}`
}

// Empty when there is none: the one kept for the app is used then (see profilePath of
// lib/apple.js).
function checkProfile(file) {
    if (!file) return true
    const path = resolve(file)
    if (!existsSync(path) || !statSync(path).isFile())
        return `Provisioning profile not found: ${file}`
    return file.endsWith('.mobileprovision') ? true : `Not a .mobileprovision file: ${file}`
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

// How a device build is signed, without --signing: as the flags given say, a .p12 or an identity
// of the keychain, so that the flags of CI need no --signing; else the team for development, which
// Xcode signs, and uno for the other distributions.
function signingFromFlags(args, given = {}) {
    if (given['identity-p12'] || process.env.UNO_IDENTITY_P12) return 'p12'
    if (given.identity || given.profile) return 'keychain'
    return !args.distribution || args.distribution === 'development' ? 'team' : 'managed'
}

// Empty when there is none: the one saved, or none, which fails only if something is to be made.
function checkP8(file) {
    if (!file) return true
    if (!existsSync(resolve(file))) return `App Store Connect key not found: ${file}`
    return file.endsWith('.p8') ? true : `Not a .p8 file: ${file}`
}

// Whether the TUI asks for the key of App Store Connect: when there is none, saved or in the
// environment, and the build will likely make something with it: the profile, when none is given
// nor kept for the app, or for --managed, its identity too.
function asksAscKey(args) {
    if (savedAscKey() || process.env.UNO_ASC_KEY) return false
    if (args.profile) return false
    const bundle_id = projectBundleId()
    return !bundle_id || !existsSync(profilePath(bundle_id, args.distribution ?? 'development'))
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
// signed, and then the team, or the identity, the provisioning profile and the key of App Store
// Connect that makes what is missing.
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
                    label: 'Managed by uno',
                    hint: '(an identity and a profile it keeps, or makes with an App Store Connect key)',
                },
                {
                    value: 'team',
                    label: 'Xcode team',
                    hint: '(an account of Xcode signs it)',
                    when: (args) => !args.distribution || args.distribution === 'development',
                },
                {
                    value: 'keychain',
                    label: 'Identity of the keychain',
                    hint: '(and a provisioning profile)',
                },
                { value: 'p12', label: '.p12 file', hint: '(and a provisioning profile)' },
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
            placeholder: 'certificates/distribution.p12, or drop it here',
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
        // Empty, the build uses the one kept for the app in ~/.uno/credentials/apple/profiles, or
        // makes one with the key of App Store Connect.
        profile: {
            badge: 'profile',
            description: 'Which provisioning profile? Empty for the one uno keeps, or makes',
            placeholder: 'certificates/App.mobileprovision, or drop it here',
            path: true,
            default: '',
            validate: checkProfile,
            when: byUno,
        },
        // The key of App Store Connect, which makes the identity and the profile that are missing,
        // and is kept once Apple takes it. Empty, the one kept, if any.
        'asc-key': {
            badge: '.p8',
            description: 'Which App Store Connect key (.p8) makes what is missing?',
            placeholder: 'AuthKey_ABC123DEFG.p8, or drop it here',
            path: true,
            default: () => process.env.UNO_ASC_KEY ?? '',
            validate: checkP8,
            ask: asksAscKey,
            when: byUno,
        },
        'asc-key-id': {
            badge: 'key id',
            description: 'What is the id of the key?',
            default: (args) =>
                process.env.UNO_ASC_KEY_ID ??
                /AuthKey_([A-Z0-9]+)\.p8$/i.exec(args['asc-key'])?.[1],
            required: true,
            validate: /^[A-Z0-9]+$/i,
            when: (args) => byUno(args) && Boolean(args['asc-key']),
        },
        'asc-issuer-id': {
            badge: 'issuer',
            description: 'What is the issuer id of the team? (App Store Connect → Integrations)',
            placeholder: '57246542-96fe-1a63-e053-0824d011072a',
            default: () => process.env.UNO_ASC_ISSUER_ID,
            required: true,
            validate: /^[0-9a-f-]{36}$/i,
            when: (args) => byUno(args) && Boolean(args['asc-key']),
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
