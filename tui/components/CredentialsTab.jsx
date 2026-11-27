import { existsSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Box, Text } from 'ink'
import { keystoreOpens, keystorePassword } from '../../commands/build/android/sign.mjs'
import {
    ARGS as CREDENTIALS_ARGS,
    apiKeyOptions,
    profileCertificateOptions,
} from '../../commands/credentials/args.mjs'
import { certificatePassword } from '../../commands/credentials/ios/certificate.mjs'
import { DISTRIBUTIONS, IDENTITY_KINDS, certificateUrl, p12Opens, profileUrl } from '../../lib/apple.js'
import { openBrowser } from '../../lib/browser.js'
import { projectConfig, recentProjects } from '../../lib/projects.js'
import { runUno } from '../runner.js'
import { theme } from '../theme.js'
import { Button } from './Button.jsx'
import { PathLabel } from './PathLabel.jsx'
import { QuestionsDialog } from './QuestionsDialog.jsx'
import { Rule } from './Rule.jsx'
import { SelectableText } from './SelectableText.jsx'
import { Tab } from './Tab.jsx'
import { Table } from './Table.jsx'

const KEYSTORE = ['credentials', '--platform', 'android', '--type', 'keystore']
const CERTIFICATE = ['credentials', '--platform', 'ios', '--type', 'certificate']
const PROFILE = ['credentials', '--platform', 'ios', '--type', 'profile']
const API_KEY = ['credentials', '--platform', 'ios', '--type', 'api-key']

// The distributions of iOS, each with a profile of its own.
const DISTRIBUTION_LABELS = {
    development: 'Development',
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
const CERTIFICATE_ARGS = {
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
const createCertificateArgs = (keys) => ({
    kind: { ...CREDENTIALS_ARGS.kind, when: undefined, default: 'distribution' },
    'issuer-id': {
        badge: 'team',
        description: 'With the key of which team?',
        options: keys,
        default: keys[0].value,
        ask: keys.length > 1,
    },
})

// The distributions a profile can be created for in a project: those it has no profile of, and that
// uno keeps a certificate for, of their kind (see profileCertificateOptions).
function creatableDistributions(row) {
    const taken = new Set((row.key?.profiles ?? []).map((profile) => profile.distribution))
    return CREDENTIALS_ARGS.distribution.options.filter(
        (option) => !taken.has(option.value) && profileCertificateOptions(option.value).length > 0,
    )
}

// The questions of creating a provisioning profile: its distribution, among the ones given, and the
// certificate it includes, asked only when uno keeps more than one of its kind.
const createProfileArgs = (distributions) => ({
    distribution: {
        ...CREDENTIALS_ARGS.distribution,
        when: undefined,
        options: distributions,
        default: distributions[0].value,
    },
    'certificate-path': {
        badge: 'certificate',
        description: 'Which certificate signs with it?',
        options: (args) => profileCertificateOptions(args.distribution),
        default: (args) => profileCertificateOptions(args.distribution)[0]?.value,
        ask: (args) => profileCertificateOptions(args.distribution).length > 1,
    },
})

// The question of importing a provisioning profile, whose distribution it says itself.
const PROFILE_ARGS = {
    file: {
        badge: 'file',
        description: 'Which provisioning profile?',
        placeholder: 'secret/App.mobileprovision, or drop it here',
        path: true,
        required: true,
        validate: fileOf('.mobileprovision', 'Provisioning profile'),
    },
}

// The questions of importing a team key of App Store Connect: the .p8, its key id, which the name
// Apple gives it has, and the issuer id of its team, checked as uno credentials checks them.
const API_KEY_ARGS = {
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
const retryApiKeyArgs = (given) => ({
    file: { ...API_KEY_ARGS.file, default: given.file, ask: false },
    'key-id': {
        ...API_KEY_ARGS['key-id'],
        default: given['key-id'],
        ask: true,
        warning: 'App Store Connect did not take the key: check its key id and the issuer id.',
    },
    'issuer-id': { ...API_KEY_ARGS['issuer-id'], default: given['issuer-id'] },
})

// What removing a credential asks first: it is gone for good.
const confirmArgs = (description, warning) => ({
    remove: {
        badge: 'confirm',
        description,
        warning,
        options: [
            { value: 'cancel', label: 'Cancel' },
            { value: 'delete', label: 'Yes, delete it' },
        ],
        default: 'cancel',
    },
})

// The questions of importing a keystore: the file, which may be dropped onto the terminal, and its
// password, asked only when the .password file next to it, if any, does not open it, and checked as
// it is typed. It goes to uno credentials in UNO_KEYSTORE_PASSWORD, never in the arguments.
const IMPORT_ARGS = {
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

// What removing a key asks first: it is gone for good, and with it the updates of what it signed.
const removeArgs = (key) =>
    confirmArgs(
        `Delete the keystore of ${key.name}?`,
        'Without a copy of it, the apps it signed cannot be updated.',
    )

// The tab of the credentials of Account, under a row of tabs of its own with a line under it, one
// for each platform: ios and android, each with another row. Android has keystores, every project
// and its keystore (see AndroidKeys), and google service account key, the key that uploads to Google
// Play, which has nothing in it yet. iOS has provisioning profiles, every project and its profiles
// (see IosProfiles), certificates, those of the account (see Certificates), and app store connect
// api key, the team keys of the account (see ApiKeys). dir: the folder open, a project or not. onModal: called
// with true while a dialog is open over it, and false after.
export function CredentialsTab({ dir, inert = false, onModal }) {
    const [platform, setPlatform] = useState('ios')
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
            <Box height={1} flexShrink={0} paddingLeft={1} paddingRight={2} gap={1}>
                <Tab
                    label="iOS"
                    active={platform === 'ios'}
                    onSelect={() => setPlatform('ios')}
                    inert={inert}
                />
                <Tab
                    label="Android"
                    active={platform === 'android'}
                    onSelect={() => setPlatform('android')}
                    inert={inert}
                />
            </Box>
            <Rule marginX={1} />
            {platform === 'android' ? (
                <Android dir={dir} inert={inert} onModal={onModal} />
            ) : (
                <Ios dir={dir} inert={inert} onModal={onModal} />
            )}
        </Box>
    )
}

// What a table calls when it copies what is selected, to show Copied (see Sections).
const CopiedContext = createContext(() => {})

// How long Copied shows.
const COPIED_FOR = 1500

// A row of tabs with a line under it, and the one chosen under them, with Copied in green at the
// bottom left for a moment when one of its tables copies what is selected. sections: [{ id, label,
// render }].
function Sections({ sections, inert }) {
    const [chosen, setChosen] = useState(sections[0].id)
    const section = sections.find((section) => section.id === chosen)
    const [copied, setCopied] = useState(null)
    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(null), COPIED_FOR)
        return () => clearTimeout(timer)
    }, [copied])
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
            <Box height={1} flexShrink={0} paddingLeft={1} paddingRight={2} gap={1}>
                {sections.map((section) => (
                    <Tab
                        key={section.id}
                        label={section.label}
                        active={section.id === chosen}
                        onSelect={() => setChosen(section.id)}
                        inert={inert}
                    />
                ))}
            </Box>
            <Rule marginX={1} />
            <Box
                flexGrow={1}
                flexBasis={0}
                flexDirection="column"
                paddingX={2}
                paddingY={1}
                overflow="hidden"
            >
                <CopiedContext.Provider value={(text) => setCopied({ text })}>
                    {section.render()}
                </CopiedContext.Provider>
            </Box>
            {copied && (
                <Box position="absolute" bottom={1} left={2}>
                    <Text color={theme.status.success}>Copied</Text>
                </Box>
            )}
        </Box>
    )
}

function Android({ dir, inert, onModal }) {
    return (
        <Sections
            inert={inert}
            sections={[
                {
                    id: 'projects',
                    label: 'Keystores',
                    render: () => <AndroidKeys dir={dir} inert={inert} onModal={onModal} />,
                },
                {
                    id: 'service-account',
                    label: 'Google service account key',
                    render: () => (
                        <Text color={theme.text.tertiary}>
                            The Google service account key, which uploads to Google Play, is coming
                            soon.
                        </Text>
                    ),
                },
            ]}
        />
    )
}

function Ios({ dir, inert, onModal }) {
    return (
        <Sections
            inert={inert}
            sections={[
                {
                    id: 'projects',
                    label: 'Provisioning profiles',
                    render: () => <IosProfiles dir={dir} inert={inert} onModal={onModal} />,
                },
                {
                    id: 'certificates',
                    label: 'Certificates (.p12)',
                    render: () => <Certificates inert={inert} onModal={onModal} />,
                },
                {
                    id: 'app-store-connect',
                    label: 'App Store Connect API key (.p8)',
                    render: () => <ApiKeys inert={inert} onModal={onModal} />,
                },
            ]}
        />
    )
}

// What the lists of credentials share: what they read with uno credentials, which load gives, the
// action running, what it said, or setMessage, and the dialog open, which onModal hears of. act runs an action of
// uno credentials, with what it says under the list, and then reads the list again. refine, when given, reads it
// again after load, to replace what load gave at once with what takes longer, like what Apple says: it resolves with
// { data, warnings }, and a warning, as when Apple cannot be reached, leaves note, which says that the list is as
// Apple said last.
function useCredentials(load, onModal, refine) {
    const [data, setData] = useState(null)
    const [note, setNote] = useState(null)
    const [busy, setBusy] = useState(null)
    const [message, setMessage] = useState(null)
    const [dialog, setDialog] = useState(null)

    // Each read is a generation: one that an action started again is left, so that it does not put back
    // what the action changed.
    const generation = useRef(0)
    const reload = () => {
        const current = ++generation.current
        const keep = (value) => current === generation.current && setData(value)
        return load()
            .then(keep)
            .then(
                () =>
                    current === generation.current &&
                    refine?.().then(({ data, warnings }) => {
                        if (current !== generation.current) return
                        setData(data)
                        setNote(staleNote(warnings))
                    }),
            )
            .catch(
                (error) => current === generation.current && setMessage({ error: error.message }),
            )
    }

    useEffect(() => {
        reload()
    }, [])

    useEffect(() => {
        onModal?.(dialog !== null)
    }, [dialog])

    // onError, when given, hears an error first, and says with true that it took it, like by asking again.
    const act = (text, args, env, onError) => {
        setDialog(null)
        setBusy(text)
        setMessage(null)
        runUno(args, { env })
            .then(
                ({ warnings }) =>
                    warnings[0] && setMessage({ warn: warnings[0].text, hint: warnings[0].hint }),
            )
            .catch(
                (error) =>
                    onError?.(error) ||
                    setMessage({ error: error.message, hint: error.event?.hint }),
            )
            .finally(() => {
                setBusy(null)
                reload()
            })
    }
    return { data, note, busy, message, setMessage, dialog, setDialog, act }
}

// What a list says when Apple did not answer, by the warnings of uno credentials: that it is as Apple
// said last; or null when it answered.
function staleNote(warnings) {
    if (warnings.length === 0) return null
    return warnings.some((warning) => /Could not reach/.test(warning.text))
        ? 'Offline: as Apple said last.'
        : 'Apple did not answer: as it said last.'
}

// Under a list: that it is as Apple said last, when it did not answer (see staleNote), the action
// running, and what uno credentials said, an error in red or a warning,
// with its hint, which a drag selects and copies (see SelectableText). inert: it is not selected.
function Status({ busy, message, note, inert }) {
    const copied = useContext(CopiedContext)
    const said = message?.error ?? message?.warn
    return (
        <>
            {note && <Text color={theme.text.tertiary}>{note}</Text>}
            {busy && <Text color={theme.text.tertiary}>{busy}…</Text>}
            {said && (
                <SelectableText
                    inert={inert}
                    onCopied={copied}
                    lines={[
                        { text: said, color: message.error ? theme.status.danger : theme.status.warning },
                        message.hint && { text: message.hint, color: theme.text.tertiary },
                    ].filter(Boolean)}
                />
            )}
        </>
    )
}

// The projects of the start screen, the recent ones (see lib/projects.js), and the one open, with
// their keys, the one open first: each by the id of its uno.config.json, once, with the folder it
// was last seen in; and after them the keys of the other projects, by their id. A project neither
// recent nor with keys is not listed, so that each one listed can be taken out: out of the recent
// ones, or with Remove.
function projectRows(keys, dir) {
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
            key: config.id && keys.find((key) => key.id === config.id),
        })
    }
    for (const key of keys) {
        if (!rows.has(key.id))
            rows.set(key.id, { id: key.id, name: key.title ?? key.id, path: key.paths[0], key })
    }
    const open = projectConfig(dir)
    const isOpen = (row) => row.path === dir || (open?.id && row.id === open.id)
    return [...rows.values()]
        .map((row) => ({ ...row, open: isOpen(row) }))
        .sort((a, b) => b.open - a.open)
}

// The first column of the tables of projects: the project, as wide as most folders need.
const PROJECT_COLUMN = { title: 'Project', width: 42 }

// What a project shows in the first column of its group: its name, in orange, and under it the
// folder it is in, in white, losing its start when it does not fit.
function projectLead(row) {
    return [
        { text: row.name, color: theme.highlight, bold: true },
        row.path && {
            node: (
                <PathLabel
                    path={row.path}
                    width={PROJECT_COLUMN.width}
                    muted
                    color={theme.text.primary}
                />
            ),
            value: row.path,
        },
    ].filter(Boolean)
}

// What a project without an id says, which its credentials are kept by.
function NoId() {
    return (
        <Text color={theme.status.warning} wrap="truncate-end">
            No id in its uno.config.json, which its credentials are kept by.
        </Text>
    )
}

// The projects and their upload keys, in a table (see Table): a project, and its keystore, by when
// it expires and its SHA-256; or that it has none, with + create and + import under it, or no id. Remove asks first, and
// + import asks the keystore and its password. What uno credentials says goes under them: an error
// in red, or the warning of a key made, to keep a copy.
function AndroidKeys({ dir, inert, onModal }) {
    const copied = useContext(CopiedContext)
    const {
        data: keys,
        busy,
        message,
        dialog,
        setDialog,
        act: run,
    } = useCredentials(
        () => runUno([...KEYSTORE, '--action', 'list', '--all']).then(({ data }) => data.keystores),
        onModal,
    )
    const act = (text, args, env) => run(text, [...KEYSTORE, ...args], env)

    const quiet = inert || busy !== null || dialog !== null
    const rows = keys ? projectRows(keys, dir) : []
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            {keys === null && !message?.error ? (
                <Text color={theme.text.tertiary}>Reading the keys…</Text>
            ) : rows.length === 0 ? (
                <Text color={theme.text.tertiary}>No projects yet.</Text>
            ) : (
                <Table
                    inert={quiet}
                    onCopied={copied}
                    columns={[
                        PROJECT_COLUMN,
                        { title: 'Keystore', width: 12 },
                        { title: 'Expires', width: 10 },
                        { title: 'SHA-256', width: 95 },
                    ]}
                    groups={rows.map((row) => ({
                        key: row.id ?? row.path,
                        lead: projectLead(row),
                        rows: row.key
                            ? [
                                  {
                                      key: 'keystore',
                                      cells: [
                                          { text: 'Upload key' },
                                          { text: row.key.expires.slice(0, 10) },
                                          { text: row.key.sha256 },
                                      ],
                                      removeId: `remove-${row.id}`,
                                      onRemove: () => setDialog({ remove: row }),
                                  },
                              ]
                            : [],
                        empty: row.id ? <></> : <NoId />,
                        footer: !row.key && row.id && (
                            <>
                                <Button
                                    id={`create-${row.id}`}
                                    label="+ Create"
                                    variant="tinted"
                                    inert={quiet}
                                    onPress={() =>
                                        act(`Creating the keystore of ${row.name}`, [
                                            '--action',
                                            'create',
                                            '--id',
                                            row.id,
                                        ])
                                    }
                                />
                                <Button
                                    id={`import-${row.id}`}
                                    label="+ Import"
                                    variant="tinted"
                                    inert={quiet}
                                    onPress={() => setDialog({ import: row })}
                                />
                            </>
                        ),
                    }))}
                />
            )}

            <Status busy={busy} message={message} inert={inert || dialog !== null} />

            {dialog?.import && (
                <QuestionsDialog
                    ARGS={IMPORT_ARGS}
                    title="Import keystore"
                    note={dialog.import.name}
                    onSubmit={({ file, password }) =>
                        act(
                            `Importing the keystore of ${dialog.import.name}`,
                            [
                                '--action',
                                'import',
                                '--file',
                                resolve(file),
                                '--id',
                                dialog.import.id,
                            ],
                            password ? { UNO_KEYSTORE_PASSWORD: password } : {},
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.remove && (
                <QuestionsDialog
                    ARGS={removeArgs(dialog.remove)}
                    title="Remove keystore"
                    note={dialog.remove.name}
                    onSubmit={({ remove }) =>
                        remove === 'delete'
                            ? act(`Deleting the keystore of ${dialog.remove.name}`, [
                                  '--action',
                                  'remove',
                                  '--id',
                                  dialog.remove.id,
                              ])
                            : setDialog(null)
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
        </Box>
    )
}

// The certificates of the account that uno keeps, which sign the apps of every project, the ones
// that expire last first, in a table (see Table): a team, by its name and its id, or its id alone
// when it has no distribution certificate to name it, and its certificates, by their kind, when they
// expire, their id in Apple, or Revoked, and their SHA-1 (see certificateIdCell).
// + create, under them, asks the kind and the team whose key has Apple make it, or says to import a
// key first; + import asks the .p12 and its password, and remove asks first.
function Certificates({ inert, onModal }) {
    const copied = useContext(CopiedContext)
    const {
        data: certificates,
        note,
        busy,
        message,
        setMessage,
        dialog,
        setDialog,
        act,
    } = useCredentials(
        () =>
            runUno([...CERTIFICATE, '--action', 'list', '--offline']).then(
                ({ data }) => data.certificates,
            ),
        onModal,
        () =>
            runUno([...CERTIFICATE, '--action', 'list']).then(({ data, warnings }) => ({
                data: data.certificates,
                warnings,
            })),
    )
    const quiet = inert || busy !== null || dialog !== null
    // The keys are read when it is pressed, so that one imported in its tab is there.
    const create = () => {
        const keys = apiKeyOptions()
        if (keys.length > 0) return setDialog({ create: keys })
        setMessage({
            error: 'uno keeps no App Store Connect API key, which has Apple create the certificates.',
            hint: 'Import the team key of the team in App Store Connect API key (.p8).',
        })
    }
    const buttons = (
        <Box gap={1}>
            <Button
                id="create-certificate"
                label="+ Create"
                variant="tinted"
                inert={quiet}
                onPress={create}
            />
            <Button
                id="import-certificate"
                label="+ Import"
                variant="tinted"
                inert={quiet}
                onPress={() => setDialog({ import: true })}
            />
        </Box>
    )
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            {/* <Text color={theme.text.tertiary}>
                Those of your Apple account, which sign the apps of every project.
            </Text> */}
            {certificates === null && !message?.error ? (
                <Text color={theme.text.tertiary}>Reading the certificates…</Text>
            ) : certificates?.length === 0 ? (
                <>
                    <Text color={theme.text.disabled}>
                        No certificates: the device builds can only be signed by Xcode.
                    </Text>
                    <Box>{buttons}</Box>
                </>
            ) : (
                <Table
                    inert={quiet}
                    onCopied={copied}
                    footer={buttons}
                    columns={[
                        { title: 'Team', width: 30 },
                        { title: 'Kind', width: 12 },
                        { title: 'Expires', width: 10 },
                        { title: 'Certificate id', width: 14 },
                        { title: 'SHA-1', width: 40 },
                    ]}
                    groups={certificateTeams(certificates ?? []).map((team) => ({
                        key: team.id,
                        lead: [
                            { text: team.name ?? team.id, color: theme.highlight, bold: true },
                            team.name && { text: team.id, color: theme.text.primary },
                        ].filter(Boolean),
                        rows: team.certificates.map((certificate) => ({
                            key: certificate.sha1,
                            cells: [
                                {
                                    text: CERTIFICATE_KINDS[certificate.kind] ?? certificate.name,
                                },
                                { text: certificate.expires.slice(0, 10) },
                                certificateIdCell(
                                    { id: certificate.certificateId, status: certificate.status },
                                    quiet,
                                ),
                                { text: certificate.sha1 },
                            ],
                            removeId: `remove-${certificate.sha1}`,
                            onRemove: () => setDialog({ remove: certificate }),
                        })),
                    }))}
                />
            )}

            <Status busy={busy} message={message} note={note} inert={inert || dialog !== null} />

            {dialog?.create && (
                <QuestionsDialog
                    ARGS={createCertificateArgs(dialog.create)}
                    title="Create certificate"
                    onSubmit={({ kind, 'issuer-id': issuer }) =>
                        act(
                            `Creating the ${CERTIFICATE_KINDS[kind]} certificate with App Store Connect`,
                            [
                                ...CERTIFICATE,
                                '--action',
                                'create',
                                '--kind',
                                kind,
                                '--issuer-id',
                                issuer,
                            ],
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.import && (
                <QuestionsDialog
                    ARGS={CERTIFICATE_ARGS}
                    title="Import certificate"
                    onSubmit={({ file, password }) =>
                        act(
                            'Importing the certificate',
                            [...CERTIFICATE, '--action', 'import', '--file', resolve(file)],
                            password ? { UNO_CERTIFICATE_PASSWORD: password } : {},
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.remove && (
                <QuestionsDialog
                    ARGS={confirmArgs(
                        `Delete the certificate ${dialog.remove.name}?`,
                        "Without a copy of its .p12 it no longer signs here, but you can create another one: the apps of the App Store are not affected. Revoking it in Apple stops the ad hoc builds it signed.",
                    )}
                    title="Remove certificate"
                    onSubmit={({ remove }) =>
                        remove === 'delete'
                            ? act(`Deleting the certificate ${dialog.remove.name}`, [
                                  ...CERTIFICATE,
                                  '--action',
                                  'remove',
                                  '--certificate-path',
                                  dialog.remove.file,
                              ])
                            : setDialog(null)
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
        </Box>
    )
}

// The team keys of App Store Connect, one for each team, like the certificates (see Certificates),
// in a table (see Table): each by its key id, its team, as uno found it in Apple, or a dash, the issuer
// id of its team and when it was added. + import, under them, asks the .p8 and the issuer id, and its key id only when the name of the .p8
// does not have it, or when App Store Connect did not take it; remove asks first.
function ApiKeys({ inert, onModal }) {
    const copied = useContext(CopiedContext)
    const {
        data: keys,
        busy,
        message,
        dialog,
        setDialog,
        act,
    } = useCredentials(
        () => runUno([...API_KEY, '--action', 'list']).then(({ data }) => data.apiKeys),
        onModal,
    )
    const quiet = inert || busy !== null || dialog !== null
    const importButton = (
        <Button
            id="import-api-key"
            label="+ Import"
            variant="tinted"
            inert={quiet}
            onPress={() => setDialog({ import: true })}
        />
    )
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            {/* <Text color={theme.text.tertiary}>
                The team keys of App Store Connect, one for each team, which make the
                certificates and profiles and upload to the App Store.
            </Text> */}
            {keys === null && !message?.error ? (
                <Text color={theme.text.tertiary}>Reading the keys…</Text>
            ) : keys?.length === 0 ? (
                <>
                    <Text color={theme.text.disabled}>
                        No keys: make a team key in App Store Connect → Users and Access →
                        Integrations → App Store Connect API, and import its .p8.
                    </Text>
                    <Box>{importButton}</Box>
                </>
            ) : (
                <Table
                    inert={quiet}
                    onCopied={copied}
                    footer={importButton}
                    columns={[
                        { title: 'Key id', width: 10 },
                        { title: 'Team', width: 10 },
                        { title: 'Issuer', width: 36 },
                        { title: 'Added', width: 10 },
                    ]}
                    groups={(keys ?? []).map((key) => ({
                        key: key.issuerId,
                        lead: [{ text: key.keyId, color: theme.highlight, bold: true }],
                        rows: [
                            {
                                key: 'key',
                                cells: [
                                    key.teamId
                                        ? { text: key.teamId }
                                        : { text: '–', color: theme.text.disabled, value: '' },
                                    { text: key.issuerId },
                                    { text: key.created.slice(0, 10) },
                                ],
                                removeId: `remove-${key.issuerId}`,
                                onRemove: () => setDialog({ remove: key }),
                            },
                        ],
                    }))}
                />
            )}

            <Status busy={busy} message={message} inert={inert || dialog !== null} />

            {dialog?.import && (
                <QuestionsDialog
                    key={dialog.retry ? 'retry' : 'import'}
                    ARGS={dialog.retry ? retryApiKeyArgs(dialog.retry) : API_KEY_ARGS}
                    title="Import App Store Connect API key"
                    onSubmit={(args) =>
                        act(
                            `Checking the key ${args['key-id']} with App Store Connect`,
                            [
                                ...API_KEY,
                                '--action',
                                'import',
                                '--file',
                                resolve(args.file),
                                '--key-id',
                                args['key-id'],
                                '--issuer-id',
                                args['issuer-id'],
                            ],
                            {},
                            // Apple did not take it: the key id taken from the name of the file,
                            // or the issuer id, is not that of the key, so they are asked again.
                            (error) =>
                                error.event?.code === 'key_rejected' &&
                                (setDialog({ import: true, retry: args }), true),
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.remove && (
                <QuestionsDialog
                    ARGS={confirmArgs(
                        `Delete the key ${dialog.remove.keyId}?`,
                        'Apple lets download a .p8 only once: without a copy, you will have to generate another key.',
                    )}
                    title="Remove App Store Connect API key"
                    onSubmit={({ remove }) =>
                        remove === 'delete'
                            ? act(`Deleting the key ${dialog.remove.keyId}`, [
                                  ...API_KEY,
                                  '--action',
                                  'remove',
                                  '--key-path',
                                  dialog.remove.file,
                              ])
                            : setDialog(null)
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
        </Box>
    )
}

// The certificates by the team of Apple they belong to, in the order they come, as { id, name,
// certificates }. The name is that of the team, which a distribution certificate has after its kind,
// like Apple Distribution: Acme Games S.L. (ZX81CPC64A); a development one has that of a person.
function certificateTeams(certificates) {
    const teams = new Map()
    for (const certificate of certificates) {
        const id = certificate.team ?? certificate.sha1
        if (!teams.has(id)) teams.set(id, { id, name: undefined, certificates: [] })
        const team = teams.get(id)
        team.certificates.push(certificate)
        if (!team.name && certificate.kind === 'distribution')
            team.name = certificate.name.match(/:\s*(.*?)\s*\([^)]*\)\s*$/)?.[1]
    }
    return [...teams.values()]
}

const CERTIFICATE_KINDS = { development: 'Development', distribution: 'Distribution' }

// The cell of the id of a certificate in Apple, { id, status, imported }: a link to its page in
// developer.apple.com, which a click opens, and a drag copies, like any cell, with No .p12 after it,
// in yellow, when uno does not keep its .p12, with its key, so that it cannot sign with it; Revoked or Expired in red when it no longer signs;
// without an id, No .p12 in yellow, No key in grey when uno keeps no key of its team, as for one
// of another account, which it cannot ask Apple about, and a dash when Apple could not be asked.
// inert: the link takes no clicks.
function certificateIdCell({ id, status, imported = true }, inert) {
    const value = id ?? ''
    if (status === 'revoked' || status === 'expired')
        return {
            text: status === 'revoked' ? 'Revoked' : 'Expired',
            color: theme.status.danger,
            value,
        }
    if (!value && !imported) return { text: 'No .p12', color: theme.status.warning, value }
    if (!value && status === 'no_key') return { text: 'No key', color: theme.text.disabled, value }
    if (!value) return { text: '–', color: theme.text.disabled, value }
    return {
        value,
        node: (
            <Box flexShrink={0}>
                <Button
                    variant="url"
                    label={value}
                    focusable={false}
                    inert={inert}
                    onPress={() => openBrowser(certificateUrl(value))}
                />
                {!imported && <Text color={theme.status.warning}> · No .p12</Text>}
            </Box>
        ),
    }
}

// The cell of the id of a provisioning profile in Apple, { id, status }: a link to its page in
// developer.apple.com, like certificateIdCell; Invalid in red when Apple has it but it no longer
// signs, as when its certificate was revoked, Deleted when Apple no longer has it, and without an id,
// No key or a dash. inert: the link takes no clicks.
function profileIdCell({ id, status }, inert) {
    const value = id ?? ''
    if (status === 'invalid' || status === 'deleted')
        return { text: status === 'invalid' ? 'Invalid' : 'Deleted', color: theme.status.danger, value }
    if (!value && status === 'no_key') return { text: 'No key', color: theme.text.disabled, value }
    if (!value) return { text: '–', color: theme.text.disabled, value }
    return {
        value,
        node: (
            <Button
                variant="url"
                label={value}
                focusable={false}
                inert={inert}
                onPress={() => openBrowser(profileUrl(value))}
            />
        ),
    }
}

// The projects and their provisioning profiles, in a table (see Table): a project, and its profiles,
// by their distribution, when they expire, their devices, their team, their id in Apple (see
// profileIdCell), and the id in Apple of the
// certificate that signs with them, the one uno keeps, or else another they include, with No .p12,
// or Revoked (see certificateIdCell);
// or that it has none, or no id. + import, under them, asks a profile, whose distribution it says,
// and remove asks first.
function IosProfiles({ dir, inert, onModal }) {
    const copied = useContext(CopiedContext)
    // The certificates of the profiles as last asked to Apple first, at once, and then as Apple says now.
    const read = (offline) =>
        runUno([...PROFILE, '--action', 'list', '--all', ...(offline ? ['--offline'] : [])]).then(
            ({ data, warnings }) => ({ data: { profiles: data.profiles }, warnings }),
        )
    const { data, note, busy, message, setMessage, dialog, setDialog, act } = useCredentials(
        () => read(true).then(({ data }) => data),
        onModal,
        () => read(false),
    )
    // The distributions are found when it is pressed, so that a certificate made in its tab counts.
    // Without any, it says what is missing: a profile includes a certificate of its kind.
    const create = (row) => {
        const distributions = creatableDistributions(row)
        if (distributions.length > 0) return setDialog({ create: { row, distributions } })
        // The profiles it lacks, and the kinds of certificate they take, which uno keeps none of.
        const taken = new Set((row.key?.profiles ?? []).map((profile) => profile.distribution))
        const missing = CREDENTIALS_ARGS.distribution.options.filter((option) => !taken.has(option.value))
        const kinds = [...new Set(missing.map((option) => DISTRIBUTIONS[option.value].identity))]
        const list = (items) => items.join(' and ')
        setMessage({
            error: `${list(missing.map((option) => option.label))} ${missing.length > 1 ? 'profiles take' : 'profile takes'} an ${list(kinds.map((kind) => IDENTITY_KINDS[kind].name))} certificate, and uno keeps none.`,
            hint: 'Create one in Certificates (.p12) with + Create, or import its .p12.',
        })
    }
    const quiet = inert || busy !== null || dialog !== null
    // The profiles by project, as projectRows takes them.
    const projects = new Map()
    for (const profile of data?.profiles ?? []) {
        if (!projects.has(profile.id))
            projects.set(profile.id, {
                id: profile.id,
                title: profile.title,
                paths: profile.paths,
                profiles: [],
            })
        projects.get(profile.id).profiles.push(profile)
    }
    const rows = data ? projectRows([...projects.values()], dir) : []
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            {data === null && !message?.error ? (
                <Text color={theme.text.tertiary}>Reading the profiles…</Text>
            ) : rows.length === 0 ? (
                <Text color={theme.text.tertiary}>No projects yet.</Text>
            ) : (
                <Table
                    inert={quiet}
                    onCopied={copied}
                    columns={[
                        PROJECT_COLUMN,
                        { title: 'Profile', width: 11 },
                        { title: 'Expires', width: 10 },
                        { title: 'Devices', width: 7 },
                        { title: 'Team', width: 10 },
                        { title: 'Profile id', width: 10 },
                        { title: 'Certificate id', width: 20 },
                    ]}
                    groups={rows.map((row) => ({
                        key: row.id ?? row.path,
                        lead: projectLead(row),
                        rows: (row.key?.profiles ?? []).map((profile) => {
                            const devices =
                                profile.distribution === 'development' ||
                                profile.distribution === 'ad-hoc'
                            return {
                                key: profile.file,
                                cells: [
                                    { text: DISTRIBUTION_LABELS[profile.distribution] },
                                    { text: profile.expires.slice(0, 10) },
                                    devices
                                        ? { text: String(profile.devices) }
                                        : { text: '–', color: theme.text.disabled, value: '' },
                                    { text: profile.team },
                                    profileIdCell(
                                        { id: profile.profileId, status: profile.profileStatus },
                                        quiet,
                                    ),
                                    certificateIdCell(
                                        {
                                            id: profile.certificateId,
                                            status: profile.certificateStatus,
                                            imported: Boolean(profile.certificate),
                                        },
                                        quiet,
                                    ),
                                ],
                                removeId: `remove-${profile.file}`,
                                onRemove: () => setDialog({ remove: { row, profile } }),
                            }
                        }),
                        empty: row.id ? <></> : <NoId />,
                        footer: row.id && (
                            <>
                                {(row.key?.profiles ?? []).length < CREDENTIALS_ARGS.distribution.options.length && (
                                    <Button
                                        id={`create-profile-${row.id}`}
                                        label="+ Create"
                                        variant="tinted"
                                        inert={quiet}
                                        onPress={() => create(row)}
                                    />
                                )}
                                <Button
                                    id={`import-profile-${row.id}`}
                                    label="+ Import"
                                    variant="tinted"
                                    inert={quiet}
                                    onPress={() => setDialog({ import: row })}
                                />
                            </>
                        ),
                    }))}
                />
            )}

            <Status busy={busy} message={message} note={note} inert={inert || dialog !== null} />

            {dialog?.create && (
                <QuestionsDialog
                    ARGS={createProfileArgs(dialog.create.distributions)}
                    title="Create provisioning profile"
                    note={dialog.create.row.name}
                    onSubmit={(args) =>
                        act(
                            `Creating the ${DISTRIBUTION_LABELS[args.distribution]} profile of ${dialog.create.row.name} with App Store Connect`,
                            [
                                ...PROFILE,
                                '--action',
                                'create',
                                '--distribution',
                                args.distribution,
                                '--certificate-path',
                                args['certificate-path'],
                                '--id',
                                dialog.create.row.id,
                            ],
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.import && (
                <QuestionsDialog
                    ARGS={PROFILE_ARGS}
                    title="Import provisioning profile"
                    note={dialog.import.name}
                    onSubmit={({ file }) =>
                        act(`Importing the provisioning profile of ${dialog.import.name}`, [
                            ...PROFILE,
                            '--action',
                            'import',
                            '--file',
                            resolve(file),
                            '--id',
                            dialog.import.id,
                        ])
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.remove && (
                <QuestionsDialog
                    ARGS={confirmArgs(
                        `Delete the ${DISTRIBUTION_LABELS[dialog.remove.profile.distribution]} profile of ${dialog.remove.row.name}?`,
                    )}
                    title="Remove provisioning profile"
                    note={dialog.remove.row.name}
                    onSubmit={({ remove }) =>
                        remove === 'delete'
                            ? act(
                                  `Deleting the provisioning profile of ${dialog.remove.row.name}`,
                                  [
                                      ...PROFILE,
                                      '--action',
                                      'remove',
                                      '--profile-path',
                                      dialog.remove.profile.file,
                                  ],
                              )
                            : setDialog(null)
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
        </Box>
    )
}
