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
const onPlatform = (...platforms) => (args) => !args.platform || platforms.includes(args.platform)
const onApple = onPlatform('apple', 'ios', 'macos')
const importing = (type) => (args) => args.type === type && args.action === 'import'
const creating = (type) => (args) => args.type === type && args.action === 'create'
const developerRequest = (args) => creating('certificate')(args) && args.kind === 'developer-id'
// The types of the account, not of a project, which take neither --project nor --all.
const ofAccount = (args) => ['certificate', 'api-key', 'service-account-key'].includes(args.type)

// The key id of a .p8 named as Apple names it, AuthKey_<key id>.p8, or undefined.
export function keyIdOf(file = '') {
    return basename(file).match(/^AuthKey_([A-Z0-9]{10})\.p8$/)?.[1]
}

// The team keys of App Store Connect kept, as the options of --issuer-id of creating a certificate.
export function apiKeyOptions() {
    return savedApiKeys().map((key) => ({ value: key.issuerId, label: key.keyId, hint: `(${key.issuerId})` }))
}

// The certificates kept that may sign a profile of the distribution given, as the options of --certificate of
// creating one, by their id: of its kind, development or distribution, and not expired. One revoked in Apple, which
// uno does not know without asking, makes Apple refuse the profile.
export function profileCertificateOptions(distribution) {
    const kind = DISTRIBUTIONS[distribution]?.identity
    return savedCertificates()
        .filter((certificate) => certificate.kind === kind && new Date(certificate.expires) > new Date())
        .map((certificate) => ({
            value: certificate.id,
            label: certificate.name,
            hint: `(${certificate.team}, expires ${String(certificate.expires).slice(0, 10)})`,
        }))
}

// A UUID, as the ids of the credentials are.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The extension of the file each type imports.
const EXTENSIONS = {
    keystore: '',
    certificate: '.p12',
    profile: '.mobileprovision',
    'api-key': '.p8',
    'service-account-key': '.json',
}

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform?',
        options: [
            { value: 'android', label: 'Android' },
            { value: 'apple', label: 'Apple' },
            { value: 'ios', label: 'iOS' },
            { value: 'macos', label: 'macOS' },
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
                value: 'service-account-key',
                label: 'Google service account key',
                hint: '(a .json of the account, which uploads to Google Play)',
                when: onPlatform('android'),
            },
            {
                value: 'certificate',
                label: 'Certificate',
                hint: '(a .p12 signing identity of the account)',
                when: onApple,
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
                when: onApple,
            },
        ],
    },
    action: {
        badge: 'do',
        description: 'What should we do?',
        options: [
            { value: 'list', label: 'List', hint: '(the ones uno keeps)' },
            {
                value: 'ensure',
                label: 'Prepare Mac App Store certificates',
                hint: '(create only missing signing identities for this team)',
                when: (args) => onPlatform('macos')(args) && ofType('certificate')(args),
            },
            {
                value: 'create',
                label: 'Create',
                hint: '(a new one)',
                when: (args) => ['keystore', 'certificate', 'profile'].some((type) => ofType(type)(args)),
            },
            { value: 'import', label: 'Import', hint: '(one you already have)' },
            { value: 'export', label: 'Export', hint: '(a copy of one, with its password, as import takes it)' },
            { value: 'remove', label: 'Remove', hint: '(deletes it)' },
        ],
    },
    // The file to import. The password of a keystore is UNO_KEYSTORE_PASSWORD, and the one of a .p12
    // UNO_CERTIFICATE_PASSWORD, or else the .password file next to it.
    file: {
        badge: 'file',
        description: 'Which file? A keystore, a .p12, a .mobileprovision, a .p8 or a .json',
        placeholder: (args) =>
            ({
                keystore: 'secret/release.jks',
                certificate: 'secret/distribution.p12',
                profile: 'secret/App.mobileprovision',
                'api-key': 'secret/AuthKey_XXXXXXXXXX.p8',
                'service-account-key': 'secret/my-project-0123456789ab.json',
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
                label: 'Apple Distribution',
                hint: '(signs iOS and macOS apps for the App Store)',
            },
            { value: 'development', label: 'Development', hint: '(signs for the devices of the team)', when: onPlatform('apple', 'ios') },
            { value: 'mac-installer', label: 'Mac Installer Distribution', hint: '(signs the .pkg)', when: onPlatform('apple', 'macos') },
            { value: 'developer-id', label: 'Developer ID Application', hint: '(direct downloads, via the Apple portal)', when: onPlatform('apple', 'macos') },
            { value: 'auto', label: 'Detect from .p12', when: (args) => !args.action || args.action === 'import' },
        ],
        default: (args) => args.action === 'import' ? 'auto' : undefined,
        when: (args) => creating('certificate')(args) || importing('certificate')(args),
    },
    team: {
        badge: 'team',
        description: 'Apple Developer Team ID for the Developer ID Application request',
        placeholder: 'ABCDE12345',
        required: true,
        validate: (value) => /^[A-Z0-9]{10}$/.test(value) || 'Enter the 10-character Apple Team ID.',
        when: developerRequest,
    },
    cer: {
        badge: 'certificate',
        description: 'The .cer downloaded from Apple. Omitting it replaces the signing request and its private key.',
        placeholder: 'Choose or drop the downloaded .cer here',
        path: true,
        default: '',
        validate: (file) => !file || (/\.cer$/i.test(file) && statSync(resolve(file), { throwIfNoEntry: false })?.isFile()) ||
            'Choose an existing .cer file.',
        when: developerRequest,
    },
    // The distribution of the profile to create. Enterprise is left out: it takes a team of the Enterprise Program.
    distribution: {
        badge: 'distribution',
        description: 'For which distribution?',
        options: [
            { value: 'app-store', label: 'App Store', hint: '(TestFlight and the App Store)' },
            { value: 'ad-hoc', label: 'Ad hoc', hint: '(the devices of the team, without Xcode)' },
            { value: 'app-development', label: 'App development', hint: '(the devices of the team, with a debugger)' },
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
            if (!doing('create', 'ensure')(args)) return undefined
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
            if (!doing('create', 'ensure')(args) || apiKeyOptions().some((option) => option.value === value)) return true
            return `uno keeps no App Store Connect API key of the team ${value}: --type api-key --action list gives the ones it keeps.`
        },
        when: (args) => importing('api-key')(args) || (creating('certificate')(args) && !developerRequest(args)) || args.action === 'ensure',
    },
    // The certificate that the profile to create includes, by its id, as list gives it. It takes the one there is of its
    // kind by default (see profileCertificateOptions); without any it fails with no_certificate, and with more than one
    // and none given with missing_arg and their options.
    certificate: {
        badge: 'certificate',
        description: 'The id of the certificate that uno keeps, as list gives it',
        required: true,
        default: (args) => {
            const options = profileCertificateOptions(args.distribution)
            if (options.length === 1) return options[0].value
            const kind = IDENTITY_KINDS[DISTRIBUTIONS[args.distribution].identity].name
            if (options.length === 0) {
                fail(`uno keeps no ${kind} certificate, which a profile of this distribution includes.`, {
                    code: 'no_certificate',
                    hint: `Create one with --type certificate --action create --kind ${DISTRIBUTIONS[args.distribution].identity}, or import its .p12.`,
                })
            }
            fail(`--certificate is required: uno keeps more than one ${kind} certificate.`, {
                code: 'missing_arg',
                exitCode: 2,
                arg: 'certificate',
                options,
            })
        },
        when: creating('profile'),
    },
    // The credential to export or remove, by its id, as list gives it.
    id: {
        badge: 'id',
        description: 'The id of the credential, as list gives it',
        required: true,
        validate: (value) => UUID.test(value) || `Not the id of a credential: ${value}`,
        when: doing('export', 'remove'),
    },
    // The folder to export to, which has to be there: never one by default, for what it writes are secrets.
    dir: {
        badge: 'dir',
        description: 'Where to? A folder',
        placeholder: '~/Downloads',
        path: true,
        folder: true,
        required: true,
        validate: (dir) =>
            (existsSync(resolve(dir)) && statSync(resolve(dir)).isDirectory()) || `Folder not found: ${dir}`,
        when: doing('export'),
    },
    // The project, by the id of its uno.config.json, by default the one of the folder.
    project: {
        badge: 'project',
        description: 'The id of the project',
        default: '',
        ask: false,
        when: (args) => !ofAccount(args) && !doing('export', 'remove')(args),
    },
    all: {
        description: 'Those of every project, not only of this one',
        type: 'boolean',
        default: false,
        ask: false,
        when: (args) => !ofAccount(args) && args.action === 'list',
    },
    config: {
        description: 'The uno.config.json of the project',
        default: 'uno.config.json',
        ask: false,
    },
})
