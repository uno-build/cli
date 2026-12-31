import { existsSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { keystoreOpens, keystorePassword } from '../../commands/build/android/sign.mjs'
import {
    ARGS as CREDENTIALS_ARGS,
    profileCertificateOptions,
} from '../../commands/credentials/args.mjs'
import { certificatePassword } from '../../commands/credentials/ios/certificate.mjs'
import { CERTIFICATES_URL, DEVELOPER_ACCOUNT_URL, p12Opens } from '../../lib/apple.js'
import { openBrowser } from '../../lib/browser.js'
import {
    certificateFor,
    temporaryDeveloperRequest,
    savedApiKeys,
    savedCertificates,
} from '../../lib/credentials.js'
import { projectConfig, recentProjects } from '../../lib/projects.js'
import { downloadsFolder, tildePath } from './paths.js'
import { PLACES } from './places.js'
import { canReveal, reveal } from './reveal.js'
import { appIdArg } from './app-id.js'

export const KEYSTORE = ['credentials', '--platform', 'android', '--type', 'keystore']
export const CERTIFICATE = ['credentials', '--platform', 'apple', '--type', 'certificate']
export const PROFILE = ['credentials', '--platform', 'ios', '--type', 'profile']
export const API_KEY = ['credentials', '--platform', 'apple', '--type', 'api-key']
export const MAC_CERTIFICATE = ['credentials', '--platform', 'macos', '--type', 'certificate']
export const SERVICE_ACCOUNT_KEY = [
    'credentials',
    '--platform',
    'android',
    '--type',
    'service-account-key',
]

// The distributions of iOS, each with a profile of its own.
export const DISTRIBUTION_LABELS = {
    'app-development': 'App development',
    'ad-hoc': 'Ad hoc',
    'app-store': 'App Store',
    enterprise: 'Enterprise',
}

// A file there, of the extension given.
const fileOf = (extension, what) => (file) => {
    if (!existsSync(resolve(file)) || !statSync(resolve(file)).isFile())
        return `${what} not found: ${file}`
    return file.endsWith(extension) || `Not a ${extension} file: ${file}`
}

// The questions of importing a certificate: the .p12, and its password, asked only when the
// .password file next to it, if any, does not open it. It goes in UNO_CERTIFICATE_PASSWORD.
export const CERTIFICATE_ARGS = {
    file: {
        badge: 'file',
        description: 'Which .p12?',
        placeholder: 'secret/distribution.p12, or drop it here',
        path: true,
        required: true,
        validate: fileOf('.p12', 'Certificate'),
    },
    password: {
        badge: 'password',
        description: 'What is the password of the .p12?',
        default: '',
        secret: true,
        ask: (args) =>
            p12Opens(resolve(args.file), certificatePassword(resolve(args.file))) !== true,
        validate: (value, args) =>
            p12Opens(resolve(args.file), value) === false
                ? `Wrong password for ${args.file}`
                : true,
    },
}

// The questions of creating a certificate: its kind, distribution by default, and the team whose key
// has Apple make it, asked only when uno keeps the keys of more than one. keys: apiKeyOptions().
export const createCertificateArgs = (keys, execute) => ({
    kind: {
        ...CREDENTIALS_ARGS.kind,
        when: undefined,
        options: CREDENTIALS_ARGS.kind.options.filter(({ value }) =>
            value === 'developer-id' || (keys.length && value !== 'auto')),
        default: keys.length ? 'distribution' : 'developer-id',
        warning: keys.length ? undefined : {
            parts: ['To create a certificate for the App Store or development, import an ',
                { link: PLACES.appStoreConnectKey.label, to: PLACES.appStoreConnectKey }],
        },
    },
    'issuer-id': {
        badge: 'team',
        description: 'With the key of which team?',
        options: keys,
        default: keys[0]?.value,
        ask: keys.length > 1,
        when: (args) => args.kind !== 'developer-id',
    },
    ...developerIdArgs(execute, (args) => args.kind === 'developer-id'),
})

function developerTeams() {
    const teams = new Set([
        ...savedApiKeys().map((key) => key.team),
        ...savedCertificates('apple').map((item) => item.team),
    ])
    return [...teams].filter((team) => /^[A-Z0-9]{10}$/.test(team)).map((value) => ({ value, label: value }))
}

// Build and Build Credentials use the same CLI commands. Only the CLI reads the key.
// Keep one request while moving between pages, even if Apple has already issued the .cer.
export function developerIdArgs(execute, creating, saved) {
    let known
    const teams = () => known ??= developerTeams()
    function portal(url) {
        return { portal: url, openPortal: canReveal() ? () => openBrowser(url) : undefined }
    }

    function wizard(back, cancel, answers, signal) {
        const team = answers['team-id'] || answers['developer-team']
        const command = [...MAC_CERTIFICATE, '--action', 'create', '--kind', 'developer-id', '--team', team]
        let page = 1
        let request
        let csr
        let generating = false
        function discard() {
            request?.clear()
            request = undefined
        }
        signal.addEventListener('abort', discard, { once: true })

        return {
            team,
            confirm: {
                text: 'Checking and saving certificate',
                async run(file) {
                    const { data } = await execute([...command, '--cer', file], request.env)
                    discard()
                    await saved?.(data)
                },
            },
            ...portal(CERTIFICATES_URL),
            get showRequest() {
                return csr && canReveal() ? () => reveal(csr) : undefined
            },
            get page() {
                return page
            },
            get csr() {
                return csr
            },
            async generate() {
                if (page !== 2 || csr || generating) return
                signal.throwIfAborted()
                const session = temporaryDeveloperRequest(team)
                generating = true
                try {
                    const { data } = await execute(command, session.env)
                    signal.throwIfAborted()
                    request = session
                    csr = data.csr
                } catch (error) {
                    session.clear()
                    throw error
                } finally {
                    generating = false
                }
            },
            next() {
                if (page === 1 || (page === 2 && csr)) page++
            },
            back() {
                if (page > 1) page--
                else back()
            },
            cancel,
        }
    }

    return {
        'developer-team': {
            badge: 'team',
            description: 'Choose a team',
            wizard: (back, cancel) => ({ back, cancel }),
            options: () => [...teams(), { value: 'other', label: 'Enter another Team ID' }],
            when: (args) => creating(args) && teams().length > 0,
        },
        'team-id': {
            ...CREDENTIALS_ARGS.team,
            description: 'Team ID',
            wizard: (back, cancel) => ({ back, cancel, ...portal(DEVELOPER_ACCOUNT_URL) }),
            when: (args) => creating(args) && (!args['developer-team'] || args['developer-team'] === 'other'),
        },
        cer: {
            ...CREDENTIALS_ARGS.cer,
            description: 'Choose the .cer file from your Downloads folder',
            placeholder: 'Drop the .cer here or paste its path',
            wizard,
            pickFrom: downloadsFolder,
            required: true,
            when: creating,
            backTo: saved ? 'signing' : undefined,
        },
    }
}

// The distributions a project has no profile of, among those the TUI offers (see
// CREDENTIALS_ARGS.distribution): + Create and + Import show only while there is one, as a project
// has one profile of each, which uno credentials never writes over.
export function freeDistributions(row) {
    const taken = new Set((row.key?.profiles ?? []).map((profile) => profile.distribution))
    return CREDENTIALS_ARGS.distribution.options.filter((option) => !taken.has(option.value))
}

// The distributions a profile can be created for in a project: those it has no profile of, and that
// uno keeps a certificate for, of their kind (see profileCertificateOptions).
export function creatableDistributions(row) {
    return freeDistributions(row).filter(
        (option) => profileCertificateOptions(option.value).length > 0,
    )
}

// The app id of the project of a folder, which a profile is for, asked while it is the provisional
// one, and registered in the team of the certificate of the profile, when it is known (see
// tui/lib/app-id.js).
const profileAppIdArg = (dir, execute) =>
    appIdArg(() => Boolean(dir), {
        dir,
        execute,
        platform: 'ios',
        team: (args) =>
            savedCertificates().find((certificate) => certificate.id === args.certificate)?.team,
    })

// The questions of creating a provisioning profile: its distribution, among the ones given, the
// certificate it includes, asked only when uno keeps more than one of its kind, and the app id of
// the project of dir.
export const createProfileArgs = (distributions, dir, execute) => ({
    distribution: {
        ...CREDENTIALS_ARGS.distribution,
        when: undefined,
        options: distributions,
        default: distributions[0].value,
    },
    certificate: {
        badge: 'certificate',
        description: 'Which certificate signs with it?',
        options: (args) => profileCertificateOptions(args.distribution),
        default: (args) => profileCertificateOptions(args.distribution)[0]?.value,
        ask: (args) => profileCertificateOptions(args.distribution).length > 1,
    },
    'app-id': profileAppIdArg(dir, execute),
})

// The questions of importing a provisioning profile, whose distribution it says itself, and the app
// id of the project of dir.
export const importProfileArgs = (dir, execute) => ({
    file: {
        badge: 'file',
        description: 'Which provisioning profile?',
        placeholder: 'secret/App.mobileprovision, or drop it here',
        path: true,
        required: true,
        validate: fileOf('.mobileprovision', 'Provisioning profile'),
    },
    'app-id': profileAppIdArg(dir, execute),
})

// The questions of importing a team key of App Store Connect: the .p8, its key id, which the name
// Apple gives it has, and the issuer id of its team, checked as uno credentials checks them.
export const API_KEY_ARGS = {
    file: {
        badge: 'file',
        description: 'Which .p8? A team key of App Store Connect',
        placeholder: 'secret/AuthKey_XXXXXXXXXX.p8, or drop it here',
        path: true,
        required: true,
        validate: fileOf('.p8', 'Key'),
    },
    'key-id': { ...CREDENTIALS_ARGS['key-id'], when: undefined },
    'issuer-id': { ...CREDENTIALS_ARGS['issuer-id'], when: undefined },
}

// The questions of importing again a key that App Store Connect did not take, with what was given:
// the same .p8, and its key id, asked this time, and the issuer id, both as they were.
export const retryApiKeyArgs = (given) => ({
    file: { ...API_KEY_ARGS.file, default: given.file, ask: false },
    'key-id': {
        ...API_KEY_ARGS['key-id'],
        default: given['key-id'],
        ask: true,
        danger: 'App Store Connect did not take the key: check its key id and the issuer id.',
    },
    'issuer-id': { ...API_KEY_ARGS['issuer-id'], default: given['issuer-id'] },
})

// The question of importing the key of a Google service account: its .json, which says the rest.
export const SERVICE_ACCOUNT_KEY_ARGS = {
    file: {
        badge: 'file',
        description: 'Which .json? The key of a Google service account',
        placeholder: 'secret/my-project-0123456789ab.json, or drop it here',
        path: true,
        required: true,
        validate: fileOf('.json', 'Key'),
    },
}

// What removing a credential asks first: it cannot be undone.
const confirmArgs = (description, danger) => ({
    remove: {
        badge: 'confirm',
        description,
        danger,
        options: [
            { value: 'cancel', label: 'Cancel' },
            { value: 'delete', label: 'Yes, delete it' },
        ],
        default: 'cancel',
    },
})

// The question of exporting a credential: the folder its copy goes to, the one of the downloads of the
// system by default (see downloadsFolder), which may be dropped onto the terminal or chosen in a window
// of the system (see uno credentials --action export).
export const exportArgs = () => ({
    dir: { ...CREDENTIALS_ARGS.dir, when: undefined, default: tildePath(downloadsFolder()) },
})

// The questions of importing a keystore: the file, which may be dropped onto the terminal, and its
// password, asked only when the .password file next to it, if any, does not open it, and checked as
// it is typed. It goes to uno credentials in UNO_KEYSTORE_PASSWORD, never in the arguments.
export const IMPORT_ARGS = {
    file: {
        badge: 'file',
        description: 'Which keystore?',
        placeholder: 'secret/release.jks, or drop it here',
        path: true,
        required: true,
        validate: (file) =>
            (existsSync(resolve(file)) && statSync(resolve(file)).isFile()) ||
            `Keystore not found: ${file}`,
    },
    password: {
        badge: 'password',
        description: 'What is the password of the keystore?',
        default: '',
        secret: true,
        ask: (args) =>
            keystoreOpens(resolve(args.file), keystorePassword(resolve(args.file))) !== true,
        validate: (value, args) =>
            keystoreOpens(resolve(args.file), value) === false
                ? `Wrong password for ${args.file}`
                : true,
    },
}

// What removing a key asks first: it cannot be undone, and with it go the updates of what it signed.
export const removeArgs = (key) =>
    confirmArgs(
        `Delete the keystore of ${key.name}?`,
        'Without a copy of it, the apps it signed cannot be updated.',
    )

// What a list says when Apple did not answer, by the warnings of uno credentials: that it is without
// what Apple says of them; or null when it answered.
export function staleNote(warnings) {
    if (warnings.length === 0) return null
    return warnings.some((warning) => /Could not reach/.test(warning.text))
        ? 'Offline: without what Apple says of them.'
        : 'Apple did not answer: without what it says of them.'
}

// The projects of the start screen, the recent ones (see lib/projects.js), and the one open, with
// their keys, the one open first: each by the id of its uno.config.json, once, with the folder it
// was last seen in; and after them the keys of the other projects, by the id of their project. A key
// is { project, title, paths }. A project neither recent nor with keys is not listed, so that each
// one listed can be taken out: out of the recent ones, or with Remove.
export function projectRows(keys, dir) {
    const rows = new Map()
    for (const known of [{ path: dir }, ...recentProjects()]) {
        const config = projectConfig(known.path)
        if (!config) continue
        const id = config.id ?? known.path
        if (rows.has(id)) continue
        rows.set(id, {
            id: config.id,
            name: config.title ?? basename(known.path),
            path: known.path,
            key: config.id && keys.find((key) => key.project === config.id),
        })
    }
    for (const key of keys) {
        if (!rows.has(key.project))
            rows.set(key.project, {
                id: key.project,
                name: key.title ?? key.project,
                path: key.paths?.[0],
                key,
            })
    }
    const open = projectConfig(dir)
    const isOpen = (row) => row.path === dir || (open?.id && row.id === open.id)
    return [...rows.values()]
        .map((row) => ({ ...row, open: isOpen(row) }))
        .sort((a, b) => b.open - a.open)
}

// Where App Store Connect lists the team keys, of the team chosen there: it has no page for one.
export const TEAM_KEYS_PAGE = 'https://appstoreconnect.apple.com/access/integrations/api'

// The page of the keys of the service account of a key in Google Cloud, by its unique id.
export const keysPage = ({ clientId, projectId }) =>
    `https://console.cloud.google.com/iam-admin/serviceaccounts/details/${clientId}/keys?project=${projectId}`

// The certificates by the team of Apple they belong to, in the order they come, as { id, name,
// certificates }. The name is that of the team, which a distribution certificate has after its kind,
// like Apple Distribution: Acme Games S.L. (ZX81CPC64A); a development one has that of a person.
export function certificateTeams(certificates) {
    const teams = new Map()
    for (const certificate of certificates) {
        const id = certificate.team ?? certificate.sha1
        if (!teams.has(id)) teams.set(id, { id, name: undefined, certificates: [] })
        const team = teams.get(id)
        team.certificates.push(certificate)
        if (!team.name && certificate.kind === 'distribution')
            team.name = certificate.name?.match(/:\s*(.*?)\s*\([^)]*\)\s*$/)?.[1]
    }
    return [...teams.values()]
}

export const CERTIFICATE_KINDS = {
    development: 'Development',
    distribution: 'Distribution',
    'mac-installer': 'Installer',
    'mac-application': 'Mac App',
    'developer-id': 'Developer ID',
}

// Show the same platforms that can select this identity for signing in Uno.
export function certificatePlatforms(certificate) {
    const platforms = []
    if (certificateFor(certificate, 'ios')) platforms.push('iOS')
    if (certificateFor(certificate, 'macos')) platforms.push('macOS')
    return platforms.join(', ') || '–'
}

export function profileProjects(profiles, dir) {
    // The profiles by project, as projectRows takes them.
    const projects = new Map()
    for (const profile of profiles) {
        if (!projects.has(profile.project))
            projects.set(profile.project, {
                project: profile.project,
                title: profile.title,
                paths: profile.paths,
                profiles: [],
            })
        projects.get(profile.project).profiles.push(profile)
    }
    return projectRows([...projects.values()], dir)
}

export const removeCertificateArgs = (record) =>
    confirmArgs(
        `Delete the certificate ${record.name}?`,
        'This removes the local copy for every project and platform that uses it. Keep a backup of the .p12. The certificate stays active at Apple.',
    )

export const removeApiKeyArgs = (record) =>
    confirmArgs(
        `Delete the key ${record.keyId}?`,
        'Apple allows one download per key. Without a copy of the .p8, you will need to generate another key.',
    )

export const removeServiceKeyArgs = (record) =>
    confirmArgs(
        `Delete the key of ${record.email}?`,
        'Google Cloud allows one download per key. Without a copy, you will need to create another key for the service account.',
    )

export const removeProfileArgs = (record, project) =>
    confirmArgs(
        `Delete the ${DISTRIBUTION_LABELS[record.distribution]} profile of ${project.name}?`,
    )

// Resolve paths in the dialog before handing them to the CLI. Passwords never
// appear in arguments, the session history, or the command line.
export function importCredential(base, answers, project) {
    const args = [...base, '--action', 'import', '--file', resolve(answers.file)]
    if (base === API_KEY)
        args.push('--key-id', answers['key-id'], '--issuer-id', answers['issuer-id'])
    if (project) args.push('--project', project)
    const env = {}
    if (answers.password) {
        if (base === KEYSTORE) env.UNO_KEYSTORE_PASSWORD = answers.password
        if (base === CERTIFICATE || base === MAC_CERTIFICATE) env.UNO_CERTIFICATE_PASSWORD = answers.password
    }
    return { args, env }
}
