// The questions of uno credentials: the platform, the type of credential and what to do with it, and what that needs.
// commands/credentials.js reads them as flags, and the TUI asks them in a dialog, so both ask the same.
import { existsSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { defineArgs } from '../../lib/args.js'
import { DISTRIBUTIONS, IDENTITY_KINDS } from '../../lib/apple.js'
import { savedApiKeys, savedCertificates } from '../../lib/credentials.js'
import { fail } from '../../lib/output.js'

const doing =
    (...actions) =>
    (args) =>
        actions.includes(args.action)
// For an option: parseFlags checks a flag before the arguments above it are known, and resolveArgs
// with them, so it holds while the one it depends on is not known.
const ofType = (type) => (args) => !args.type || args.type === type
const onPlatform = (platform) => (args) => !args.platform || args.platform === platform
const removing = (type) => (args) => args.type === type && args.action === 'remove'
const importing = (type) => (args) => args.type === type && args.action === 'import'
const creating = (type) => (args) => args.type === type && args.action === 'create'
// The types of the account, not of a project, which take neither --id nor --all.
const ofAccount = (args) => args.type === 'certificate' || args.type === 'api-key'

// The key id of a .p8 named as Apple names it, AuthKey_<key id>.p8, or undefined.
export function keyIdOf(file = '') {
    return basename(file).match(/^AuthKey_([A-Z0-9]{10})\.p8$/)?.[1]
}

// The team keys of App Store Connect kept, as the options of --issuer-id of creating a certificate.
export function apiKeyOptions() {
    return savedApiKeys().map((key) => ({ value: key.issuerId, label: key.keyId, hint: `(${key.issuerId})` }))
}

// The certificates kept that may sign a profile of the distribution given, as the options of --certificate-path of
// creating one: of its kind, development or distribution, not expired, and not revoked, as list last asked Apple.
export function profileCertificateOptions(distribution) {
    const kind = DISTRIBUTIONS[distribution]?.identity
    return savedCertificates()
        .filter(
            (certificate) =>
                certificate.kind === kind &&
                new Date(certificate.expires) > new Date() &&
                certificate.status !== 'revoked',
        )
        .map((certificate) => ({
            value: certificate.file,
            label: certificate.name,
            hint: `(${certificate.team}, expires ${String(certificate.expires).slice(0, 10)})`,
        }))
}

// The extension of the file each type imports.
const EXTENSIONS = { keystore: '', certificate: '.p12', profile: '.mobileprovision', 'api-key': '.p8' }

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform?',
        options: [
            { value: 'android', label: 'Android' },
            { value: 'ios', label: 'iOS' },
        ],
    },
    type: {
        badge: 'type',
        description: 'Which credential?',
        options: [
            {
                value: 'keystore',
                label: 'Keystore',
                hint: '(signs the release builds of a project)',
                when: onPlatform('android'),
            },
            {
                value: 'certificate',
                label: 'Certificate',
                hint: '(a .p12 of the account, which signs the apps of every project)',
                when: onPlatform('ios'),
            },
            {
                value: 'profile',
                label: 'Provisioning profile',
                hint: '(a .mobileprovision of a project, for one distribution)',
                when: onPlatform('ios'),
            },
            {
                value: 'api-key',
                label: 'App Store Connect API key',
                hint: '(a team .p8, which makes certificates and profiles and uploads to the App Store)',
                when: onPlatform('ios'),
            },
        ],
    },
    action: {
        badge: 'do',
        description: 'What should we do?',
        options: [
            { value: 'list', label: 'List', hint: '(the ones uno keeps)' },
            {
                value: 'create',
                label: 'Create',
                hint: '(a new one)',
                when: (args) => ['keystore', 'certificate', 'profile'].some((type) => ofType(type)(args)),
            },
            { value: 'import', label: 'Import', hint: '(one you already have)' },
            { value: 'remove', label: 'Remove', hint: '(deletes it for good)' },
        ],
    },
    // The file to import. The password of a keystore is UNO_KEYSTORE_PASSWORD, and the one of a .p12
    // UNO_CERTIFICATE_PASSWORD, or else the .password file next to it.
    file: {
        badge: 'file',
        description: 'Which file? A keystore, a .p12, a .mobileprovision or a .p8',
        placeholder: (args) =>
            ({
                keystore: 'secret/release.jks',
                certificate: 'secret/distribution.p12',
                profile: 'secret/App.mobileprovision',
                'api-key': 'secret/AuthKey_XXXXXXXXXX.p8',
            })[args.type],
        path: true,
        required: true,
        validate: (file, args) => {
            if (!existsSync(resolve(file)) || !statSync(resolve(file)).isFile())
                return `File not found: ${file}`
            const extension = EXTENSIONS[args.type]
            return !extension || file.endsWith(extension) || `Not a ${extension} file: ${file}`
        },
        when: doing('import'),
    },
    // The kind of certificate to create: distribution signs for the App Store and ad hoc, development for the devices
    // of the team.
    kind: {
        badge: 'kind',
        description: 'Which kind of certificate?',
        options: [
            {
                value: 'distribution',
                label: 'Distribution',
                hint: '(signs for the App Store and ad hoc)',
            },
            { value: 'development', label: 'Development', hint: '(signs for the devices of the team)' },
        ],
        when: creating('certificate'),
    },
    // The distribution of the profile to create. Enterprise is left out: it takes a team of the Enterprise Program.
    distribution: {
        badge: 'distribution',
        description: 'For which distribution?',
        options: [
            { value: 'app-store', label: 'App Store', hint: '(TestFlight and the App Store)' },
            { value: 'ad-hoc', label: 'Ad hoc', hint: '(the devices of the team, without Xcode)' },
            { value: 'development', label: 'Development', hint: '(the devices of the team, with a debugger)' },
        ],
        when: creating('profile'),
    },
    // The key id of a team key of App Store Connect, which the name of its .p8 has when Apple named it:
    // then the TUI does not ask it.
    'key-id': {
        badge: 'key id',
        description: 'What is the key id? App Store Connect shows it next to the key',
        default: (args) => keyIdOf(args.file),
        ask: (args) => !keyIdOf(args.file),
        placeholder: 'XXXXXXXXXX',
        required: true,
        validate: (value) => /^[A-Z0-9]{10}$/.test(value) || `Not a key id: ${value}`,
        when: importing('api-key'),
    },
    // The issuer id of the team of the key, which is not in the .p8. Creating a certificate takes the one of a team
    // whose key uno keeps, the one there is by default; without any it fails with no_api_key, and with more than one
    // and none given with missing_arg and their options.
    'issuer-id': {
        badge: 'issuer id',
        description: 'What is the issuer id? It is on top of Users and Access → Integrations → App Store Connect API',
        placeholder: '57246542-96fe-1a63-e053-0824d011072a',
        required: true,
        default: (args) => {
            if (args.action !== 'create') return undefined
            const options = apiKeyOptions()
            if (options.length === 1) return options[0].value
            if (options.length === 0) {
                fail('uno keeps no App Store Connect API key, which has Apple create the certificates.', {
                    code: 'no_api_key',
                    hint: 'Import the team key of the team with --type api-key --action import.',
                })
            }
            fail('--issuer-id is required: uno keeps the keys of more than one team.', {
                code: 'missing_arg',
                exitCode: 2,
                arg: 'issuer-id',
                options,
            })
        },
        validate: (value, args) => {
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
                return `Not an issuer id: ${value}`
            if (args.action !== 'create' || apiKeyOptions().some((option) => option.value === value)) return true
            return `uno keeps no App Store Connect API key of the team ${value}: --type api-key --action list gives the ones it keeps.`
        },
        when: (args) => importing('api-key')(args) || creating('certificate')(args),
    },
    // The certificate to remove, or that signs the profile to create, by the path uno keeps it at, which list gives:
    // never one out of ~/.uno/credentials/apple/certificates. Creating a profile takes the one there is of its kind
    // by default (see profileCertificateOptions); without any it fails with no_certificate, and with more than one and
    // none given with missing_arg and their options.
    'certificate-path': {
        badge: 'certificate',
        description: 'The .p12 that uno keeps, as list gives it',
        required: true,
        default: (args) => {
            if (args.action !== 'create') return undefined
            const options = profileCertificateOptions(args.distribution)
            if (options.length === 1) return options[0].value
            const kind = IDENTITY_KINDS[DISTRIBUTIONS[args.distribution].identity].name
            if (options.length === 0) {
                fail(`uno keeps no ${kind} certificate, which a profile of this distribution includes.`, {
                    code: 'no_certificate',
                    hint: `Create one with --type certificate --action create --kind ${DISTRIBUTIONS[args.distribution].identity}, or import its .p12.`,
                })
            }
            fail(`--certificate-path is required: uno keeps more than one ${kind} certificate.`, {
                code: 'missing_arg',
                exitCode: 2,
                arg: 'certificate-path',
                options,
            })
        },
        when: (args) => removing('certificate')(args) || creating('profile')(args),
    },
    // The profile to remove, by the path uno keeps it at, which list gives: never one out of
    // ~/.uno/credentials/projects.
    'profile-path': {
        badge: 'profile',
        description: 'The .mobileprovision that uno keeps, as list gives it',
        required: true,
        when: removing('profile'),
    },
    // The key to remove, by the path uno keeps it at, which list gives: never one out of
    // ~/.uno/credentials/apple/api-keys.
    'key-path': {
        badge: 'key',
        description: 'The .p8 that uno keeps, as list gives it',
        required: true,
        when: removing('api-key'),
    },
    // The project, by the id of its uno.config.json. Removing a keystore takes it always given,
    // never from the folder, so that the key of another project is not removed by mistake.
    id: {
        badge: 'project',
        description: 'The id of the project',
        default: '',
        ask: removing('keystore'),
        validate: (value, args) =>
            args.type === 'keystore' && args.action === 'remove' && !value
                ? '--id is required to remove a keystore: it is never taken from the folder.'
                : true,
        when: (args) => !ofAccount(args),
    },
    all: {
        description: 'Those of every project, not only of this one',
        type: 'boolean',
        default: false,
        ask: false,
        when: (args) => !ofAccount(args) && args.action === 'list',
    },
    // Lists the certificates, or the profiles with their certificates, without asking Apple, with their status as it
    // was last asked: at once, and without a network.
    offline: {
        description: 'Without asking Apple: their status as it was last asked',
        type: 'boolean',
        default: false,
        ask: false,
        when: (args) => (args.type === 'certificate' || args.type === 'profile') && args.action === 'list',
    },
    config: {
        description: 'The uno.config.json of the project',
        default: 'uno.config.json',
        ask: false,
    },
})
