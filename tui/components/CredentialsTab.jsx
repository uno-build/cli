import { existsSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { useEffect, useRef, useState } from 'react'
import { Box, Text, useBoxMetrics } from 'ink'
import { keystoreOpens, keystorePassword } from '../../commands/build/android/sign.mjs'
import { ARGS as CREDENTIALS_ARGS } from '../../commands/credentials/args.mjs'
import { certificatePassword } from '../../commands/credentials/ios/certificate.mjs'
import { p12Opens } from '../../lib/apple.js'
import { projectConfig, readProjects } from '../../lib/projects.js'
import { tildePath } from '../paths.js'
import { runUno } from '../runner.js'
import { theme } from '../theme.js'
import { Button } from './Button.jsx'
import { Copyable } from './Copyable.jsx'
import { PathLabel } from './PathLabel.jsx'
import { QuestionsDialog } from './QuestionsDialog.jsx'
import { Rule } from './Rule.jsx'
import { Tab } from './Tab.jsx'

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

// A row of tabs with a line under it, and the one chosen under them. sections: [{ id, label, render }].
function Sections({ sections, inert }) {
    const [chosen, setChosen] = useState(sections[0].id)
    const section = sections.find((section) => section.id === chosen)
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
                {section.render()}
            </Box>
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
// action running, what it said, and the dialog open, which onModal hears of. act runs an action of
// uno credentials, with what it says under the list, and then reads the list again.
function useCredentials(load, onModal) {
    const [data, setData] = useState(null)
    const [busy, setBusy] = useState(null)
    const [message, setMessage] = useState(null)
    const [dialog, setDialog] = useState(null)

    const reload = () =>
        load()
            .then(setData)
            .catch((error) => setMessage({ error: error.message }))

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
    return { data, busy, message, dialog, setDialog, act }
}

// Under a list: the action running, and what uno credentials said, an error in red or a warning.
function Status({ busy, message }) {
    return (
        <>
            {busy && <Text color={theme.text.tertiary}>{busy}…</Text>}
            {message?.error && (
                <Box flexDirection="column">
                    <Text color={theme.status.danger}>{message.error}</Text>
                    {message.hint && <Text color={theme.text.tertiary}>{message.hint}</Text>}
                </Box>
            )}
            {message?.warn && (
                <Box flexDirection="column">
                    <Text color={theme.status.warning}>{message.warn}</Text>
                    {message.hint && <Text color={theme.text.tertiary}>{message.hint}</Text>}
                </Box>
            )}
        </>
    )
}

// The projects uno knows (see lib/projects.js) with their upload keys, the one open first: each by
// the id of its uno.config.json, once, with the folder it was last seen in, and the keys of projects
// it no longer knows after them, by their id.
function projectRows(keys, dir) {
    const rows = new Map()
    for (const known of readProjects()) {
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

// The projects and their upload keys, each in a few rows with a line between them (see
// ProjectRow): remove asks first, and + import asks the keystore and its password. What uno credentials says goes under them: an error in red, or
// the warning of a key made, to keep a copy.
function AndroidKeys({ dir, inert, onModal }) {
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
                <Box flexDirection="column">
                    {rows.map((row, index) => [
                        index > 0 && <Rule key={`rule-${row.id ?? row.path}`} marginY={0} />,
                        <ProjectRow
                            key={row.id ?? row.path}
                            row={row}
                            inert={quiet}
                            onCreate={() =>
                                act(`Creating the keystore of ${row.name}`, [
                                    '--action',
                                    'create',
                                    '--id',
                                    row.id,
                                ])
                            }
                            onImport={() => setDialog({ import: row })}
                            onRemove={() => setDialog({ remove: row })}
                        />,
                    ])}
                </Box>
            )}

            <Status busy={busy} message={message} />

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

// A project, like those of iOS (see IosProjectRow): its name, in white, and the folder it is in, in
// orange; then, a row apart, its key, by when it expires and its SHA-256, with remove on the right,
// and where it is kept, darker, both of which a click copies, losing its start when it does not fit;
// or that it has none, with + create and + import under it, or no id, which its credentials are
// kept by. The one open goes first, unmarked.
function ProjectRow({ row, inert, onCreate, onImport, onRemove }) {
    const { key } = row
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    return (
        <Box flexDirection="column">
            <Box gap={2}>
                <Box ref={ref} flexGrow={1} flexShrink={1} flexBasis={0} gap={1} overflow="hidden">
                    <Box flexShrink={0}>
                        <Text color={theme.text.primary} bold wrap="truncate-end">
                            {row.name}
                        </Text>
                    </Box>
                    {row.path && (
                        <Box marginLeft={1}>
                            <PathLabel
                                path={row.path}
                                width={Math.max(0, width - row.name.length - 3)}
                                muted
                                color={theme.highlight}
                            />
                        </Box>
                    )}
                </Box>
            </Box>
            <Box marginLeft={2} marginTop={key ? 1 : 0} flexDirection="column" gap={key ? 0 : 1}>
                {key ? (
                    <>
                        <Box gap={2}>
                            <Box
                                flexGrow={1}
                                flexShrink={1}
                                flexBasis={0}
                                gap={1}
                                overflow="hidden"
                            >
                                <Box flexShrink={0}>
                                    <Text>
                                        <Text color={theme.text.primary}>Keystore</Text>
                                        <Text color={theme.text.tertiary}>
                                            {` · Expires ${key.expires.slice(0, 10)} ·`}
                                        </Text>
                                    </Text>
                                </Box>
                                <Copyable value={key.sha256} inert={inert}>
                                    SHA-256 {key.sha256}
                                </Copyable>
                            </Box>
                            <Button
                                id={`remove-${row.id}`}
                                label="Remove"
                                variant="quiet"
                                inert={inert}
                                onPress={onRemove}
                            />
                        </Box>
                        <Copyable
                            value={key.file}
                            color={theme.text.disabled}
                            wrap="truncate-start"
                            inert={inert}
                        >
                            {tildePath(key.file)}
                        </Copyable>
                    </>
                ) : row.id ? (
                    <>
                        <Text color={theme.text.disabled}>No keystore.</Text>
                        <Box gap={2}>
                            <Button
                                id={`create-${row.id}`}
                                label="+ Create"
                                variant="tinted"
                                inert={inert}
                                onPress={onCreate}
                            />
                            <Button
                                id={`import-${row.id}`}
                                label="+ Import"
                                variant="tinted"
                                inert={inert}
                                onPress={onImport}
                            />
                        </Box>
                    </>
                ) : (
                    <Text color={theme.status.warning} wrap="truncate-end">
                        No id in its uno.config.json, which its credentials are kept by.
                    </Text>
                )}
            </Box>
        </Box>
    )
}

// The certificates of the account that uno keeps, which sign the apps of every project, the ones
// that expire last first, by their team, with a line between teams (see TeamRow): + import, under them, asks the
// .p12 and its password, and remove asks first.
function Certificates({ inert, onModal }) {
    const {
        data: certificates,
        busy,
        message,
        dialog,
        setDialog,
        act,
    } = useCredentials(
        () => runUno([...CERTIFICATE, '--action', 'list']).then(({ data }) => data.certificates),
        onModal,
    )
    const quiet = inert || busy !== null || dialog !== null
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            <Text color={theme.text.tertiary}>
                Those of your Apple account, which sign the apps of every project.
            </Text>
            {certificates === null && !message?.error ? (
                <Text color={theme.text.tertiary}>Reading the certificates…</Text>
            ) : certificates?.length === 0 ? (
                <Text color={theme.text.disabled}>
                    No certificates: the device builds can only be signed by Xcode.
                </Text>
            ) : (
                <Box flexDirection="column">
                    {certificateTeams(certificates ?? []).map((team, index) => [
                        index > 0 && <Rule key={`rule-${team.id}`} marginY={0} />,
                        <TeamRow
                            key={team.id}
                            team={team}
                            inert={quiet}
                            onRemove={(certificate) => setDialog({ remove: certificate })}
                        />,
                    ])}
                </Box>
            )}

            <Box>
                <Button
                    id="import-certificate"
                    label="+ Import"
                    variant="tinted"
                    inert={quiet}
                    onPress={() => setDialog({ import: true })}
                />
            </Box>

            <Status busy={busy} message={message} />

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
                        'Without a copy of its .p12, its key is lost: Apple cannot give it back.',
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

// The team keys of App Store Connect, one for each team, like the certificates (see Certificates):
// + import, under them, asks the .p8 and the issuer id, and its key id only when the name of the .p8
// does not have it, or when App Store Connect did not take it; remove asks first.
function ApiKeys({ inert, onModal }) {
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
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            <Text color={theme.text.tertiary}>
                The team keys of App Store Connect, one for each team, which make the
                certificates and profiles and upload to the App Store.
            </Text>
            {keys === null && !message?.error ? (
                <Text color={theme.text.tertiary}>Reading the keys…</Text>
            ) : keys?.length === 0 ? (
                <Text color={theme.text.disabled}>
                    No keys: make a team key in App Store Connect → Users and Access → Integrations →
                    App Store Connect API, and import its .p8.
                </Text>
            ) : (
                <Box flexDirection="column">
                    {(keys ?? []).map((key, index) => [
                        index > 0 && <Rule key={`rule-${key.issuerId}`} marginY={0} />,
                        <ApiKeyRow
                            key={key.issuerId}
                            apiKey={key}
                            inert={quiet}
                            onRemove={() => setDialog({ remove: key })}
                        />,
                    ])}
                </Box>
            )}

            <Box>
                <Button
                    id="import-api-key"
                    label="+ Import"
                    variant="tinted"
                    inert={quiet}
                    onPress={() => setDialog({ import: true })}
                />
            </Box>

            <Status busy={busy} message={message} />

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

// A key, in two rows: its key id, in white, when it was imported and the issuer id of its team,
// with remove on the right, and where it is kept, darker, both of which a click copies.
function ApiKeyRow({ apiKey, inert, onRemove }) {
    return (
        <Box flexDirection="column">
            <Box gap={2}>
                <Box flexGrow={1} flexShrink={1} flexBasis={0} gap={1} overflow="hidden">
                    <Box flexShrink={0}>
                        <Text>
                            <Text color={theme.text.primary}>Key {apiKey.keyId}</Text>
                            <Text color={theme.text.tertiary}>
                                {` · Added ${apiKey.created.slice(0, 10)} ·`}
                            </Text>
                        </Text>
                    </Box>
                    <Copyable value={apiKey.issuerId} inert={inert}>
                        Issuer {apiKey.issuerId}
                    </Copyable>
                </Box>
                <Button
                    id={`remove-${apiKey.issuerId}`}
                    label="Remove"
                    variant="quiet"
                    inert={inert}
                    onPress={onRemove}
                />
            </Box>
            <Copyable
                value={apiKey.file}
                color={theme.text.disabled}
                wrap="truncate-start"
                inert={inert}
            >
                {tildePath(apiKey.file)}
            </Copyable>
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

// A team, like a project (see IosProjectRow): its name, in white, and its id, in orange, or its id
// alone, in white, when it has no distribution certificate to name it; then its certificates, a row
// apart from it and from each other (see CertificateRow).
function TeamRow({ team, inert, onRemove }) {
    return (
        <Box flexDirection="column">
            <Box gap={2} overflow="hidden">
                <Text color={theme.text.primary} bold wrap="truncate-end">
                    {team.name ?? team.id}
                </Text>
                {team.name && <Text color={theme.highlight}>{team.id}</Text>}
            </Box>
            <Box marginLeft={2} marginTop={1} flexDirection="column" gap={1}>
                {team.certificates.map((certificate) => (
                    <CertificateRow
                        key={certificate.sha1}
                        certificate={certificate}
                        inert={inert}
                        onRemove={() => onRemove(certificate)}
                    />
                ))}
            </Box>
        </Box>
    )
}

// A certificate, in two rows: its kind, in white, when it expires and its SHA-1, with remove on the
// right, and where it is kept, darker, both of which a click copies.
function CertificateRow({ certificate, inert, onRemove }) {
    return (
        <Box flexDirection="column">
            <Box gap={2}>
                <Box flexGrow={1} flexShrink={1} flexBasis={0} gap={1} overflow="hidden">
                    <Box flexShrink={0}>
                        <Text>
                            <Text color={theme.text.primary}>
                                {CERTIFICATE_KINDS[certificate.kind] ?? certificate.name}
                            </Text>
                            <Text color={theme.text.tertiary}>
                                {` · Expires ${certificate.expires.slice(0, 10)} ·`}
                            </Text>
                        </Text>
                    </Box>
                    <Copyable value={certificate.sha1} inert={inert}>
                        SHA-1 {certificate.sha1}
                    </Copyable>
                </Box>
                <Button
                    id={`remove-${certificate.sha1}`}
                    label="Remove"
                    variant="quiet"
                    inert={inert}
                    onPress={onRemove}
                />
            </Box>
            <Copyable
                value={certificate.file}
                color={theme.text.disabled}
                wrap="truncate-start"
                inert={inert}
            >
                {tildePath(certificate.file)}
            </Copyable>
        </Box>
    )
}

// The projects and their provisioning profiles, each in a few rows with a line between them (see
// IosProjectRow): + import asks a profile, whose distribution it says, and remove asks first.
function IosProfiles({ dir, inert, onModal }) {
    const { data, busy, message, dialog, setDialog, act } = useCredentials(
        () =>
            Promise.all([
                runUno([...PROFILE, '--action', 'list', '--all']),
                runUno([...CERTIFICATE, '--action', 'list']),
            ]).then(([profiles, certificates]) => ({
                profiles: profiles.data.profiles,
                certificates: certificates.data.certificates,
            })),
        onModal,
    )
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
    const certificateName = (sha1) =>
        data?.certificates.find((certificate) => certificate.sha1 === sha1)?.name
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            {data === null && !message?.error ? (
                <Text color={theme.text.tertiary}>Reading the profiles…</Text>
            ) : rows.length === 0 ? (
                <Text color={theme.text.tertiary}>No projects yet.</Text>
            ) : (
                <Box flexDirection="column">
                    {rows.map((row, index) => [
                        index > 0 && <Rule key={`rule-${row.id ?? row.path}`} marginY={0} />,
                        <IosProjectRow
                            key={row.id ?? row.path}
                            row={row}
                            certificateName={certificateName}
                            inert={quiet}
                            onImport={() => setDialog({ import: row })}
                            onRemove={(profile) => setDialog({ remove: { row, profile } })}
                        />,
                    ])}
                </Box>
            )}

            <Status busy={busy} message={message} />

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

// A project and its provisioning profiles: its name, in white, and the folder it is in, in orange;
// then each profile, by its distribution, when it
// expires, its devices and the certificate uno keeps that it includes, or that there is none, in
// yellow, with remove on the right, a row apart from it and from each other, and where it is kept, darker, which a click copies; or that it
// has none, or no id, which its credentials are kept by; and, under them, + import.
function IosProjectRow({ row, certificateName, inert, onImport, onRemove }) {
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    const profiles = row.key?.profiles ?? []
    return (
        <Box flexDirection="column">
            <Box gap={2}>
                <Box ref={ref} flexGrow={1} flexShrink={1} flexBasis={0} gap={1} overflow="hidden">
                    <Box flexShrink={0}>
                        <Text color={theme.text.primary} bold wrap="truncate-end">
                            {row.name}
                        </Text>
                    </Box>
                    {row.path && (
                        <Box marginLeft={1}>
                            <PathLabel
                                path={row.path}
                                width={Math.max(0, width - row.name.length - 3)}
                                muted
                                color={theme.highlight}
                            />
                        </Box>
                    )}
                </Box>
            </Box>
            <Box
                marginLeft={2}
                marginTop={profiles.length > 0 ? 1 : 0}
                flexDirection="column"
                gap={1}
            >
                {profiles.map((profile) => {
                    const signer = profile.certificate && certificateName(profile.certificate)
                    const devices =
                        profile.distribution === 'development' || profile.distribution === 'ad-hoc'
                            ? ` · ${profile.devices} ${profile.devices === 1 ? 'device' : 'devices'}`
                            : ''
                    return (
                        <Box key={profile.file} flexDirection="column">
                            <Box gap={2}>
                                <Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
                                    <Text wrap="truncate-end">
                                        <Text color={theme.text.primary}>
                                            {DISTRIBUTION_LABELS[profile.distribution]}
                                        </Text>
                                        <Text color={theme.text.tertiary}>
                                            {` · Expires ${profile.expires.slice(0, 10)}${devices} · `}
                                        </Text>
                                        {signer ? (
                                            <Text color={theme.text.tertiary}>{signer}</Text>
                                        ) : (
                                            <Text color={theme.status.warning}>
                                                No certificate of it: import its .p12
                                            </Text>
                                        )}
                                    </Text>
                                </Box>
                                <Button
                                    id={`remove-${profile.file}`}
                                    label="Remove"
                                    variant="quiet"
                                    inert={inert}
                                    onPress={() => onRemove(profile)}
                                />
                            </Box>
                            <Copyable
                                value={profile.file}
                                color={theme.text.disabled}
                                wrap="truncate-start"
                                inert={inert}
                            >
                                {tildePath(profile.file)}
                            </Copyable>
                        </Box>
                    )
                })}
                {profiles.length === 0 &&
                    (row.id ? (
                        <Text color={theme.text.disabled}>
                            No provisioning profiles: device builds need an Apple account in Xcode,
                            or a profile imported here.
                        </Text>
                    ) : (
                        <Text color={theme.status.warning} wrap="truncate-end">
                            No id in its uno.config.json, which its credentials are kept by.
                        </Text>
                    ))}
                {row.id && (
                    <Box>
                        <Button
                            id={`import-profile-${row.id}`}
                            label="+ Import"
                            variant="tinted"
                            inert={inert}
                            onPress={onImport}
                        />
                    </Box>
                )}
            </Box>
        </Box>
    )
}
