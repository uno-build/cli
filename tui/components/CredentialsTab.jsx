import { existsSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { useEffect, useRef, useState } from 'react'
import { Box, Text, useBoxMetrics } from 'ink'
import { keystoreOpens, keystorePassword } from '../../commands/build/android/sign.mjs'
import { projectConfig, readProjects } from '../../lib/projects.js'
import { tildePath } from '../paths.js'
import { runUno } from '../runner.js'
import { palette, theme } from '../theme.js'
import { Button } from './Button.jsx'
import { Copyable } from './Copyable.jsx'
import { PathLabel } from './PathLabel.jsx'
import { QuestionsDialog } from './QuestionsDialog.jsx'
import { Rule } from './Rule.jsx'
import { Tab } from './Tab.jsx'

const KEYSTORE = ['credentials', '--platform', 'android', '--type', 'keystore']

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
const removeArgs = (key) => ({
    remove: {
        badge: 'confirm',
        description: `Delete the keystore of ${key.name}?`,
        warning: 'Without a copy of it, the apps it signed cannot be updated.',
        options: [
            { value: 'cancel', label: 'Cancel' },
            { value: 'delete', label: 'Yes, delete it' },
        ],
        default: 'cancel',
    },
})

// The tab of the credentials of Account, under a row of tabs of its own with a line under it, one
// for each platform: android, and ios, which has nothing in it yet. Android has another row, with
// projects, every project and its upload key (see AndroidKeys), and google service account key, the
// key that uploads to Google Play, which has nothing in it yet. dir: the folder open, a project or
// not. onModal: called with true while a dialog is open over it, and false after.
export function CredentialsTab({ dir, inert = false, onModal }) {
    const [platform, setPlatform] = useState('android')
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
            <Box height={1} flexShrink={0} paddingLeft={1} paddingRight={2} gap={1}>
                <Tab
                    label="Android"
                    active={platform === 'android'}
                    onSelect={() => setPlatform('android')}
                    inert={inert}
                />
                <Tab
                    label="iOS"
                    active={platform === 'ios'}
                    onSelect={() => setPlatform('ios')}
                    inert={inert}
                />
            </Box>
            <Rule marginX={1} />
            {platform === 'android' ? (
                <Android dir={dir} inert={inert} onModal={onModal} />
            ) : (
                <Box paddingX={2} paddingY={1}>
                    <Text color={theme.text.tertiary}>
                        The certificates and profiles of iOS are coming soon.
                    </Text>
                </Box>
            )}
        </Box>
    )
}

function Android({ dir, inert, onModal }) {
    const [section, setSection] = useState('projects')
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
            <Box height={1} flexShrink={0} paddingLeft={1} paddingRight={2} gap={1}>
                <Tab
                    label="Projects"
                    active={section === 'projects'}
                    onSelect={() => setSection('projects')}
                    inert={inert}
                />
                <Tab
                    label="Google service account key"
                    active={section === 'service-account'}
                    onSelect={() => setSection('service-account')}
                    inert={inert}
                />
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
                {section === 'projects' ? (
                    <AndroidKeys dir={dir} inert={inert} onModal={onModal} />
                ) : (
                    <Text color={theme.text.tertiary}>
                        The Google service account key, which uploads to Google Play, is coming
                        soon.
                    </Text>
                )}
            </Box>
        </Box>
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
    const [keys, setKeys] = useState(null)
    const [busy, setBusy] = useState(null)
    const [message, setMessage] = useState(null)
    // The dialog open: null, { import: row } or { remove: row }.
    const [dialog, setDialog] = useState(null)

    const load = () =>
        runUno([...KEYSTORE, '--action', 'list', '--all'])
            .then(({ data }) => setKeys(data.keystores))
            .catch((error) => setMessage({ error: error.message }))

    useEffect(() => {
        load()
    }, [])

    useEffect(() => {
        onModal?.(dialog !== null)
    }, [dialog])

    // Runs an action of uno credentials, with what it says under the list, and the list again.
    const act = (text, args, env) => {
        setDialog(null)
        setBusy(text)
        setMessage(null)
        runUno([...KEYSTORE, ...args], { env })
            .then(
                ({ warnings }) =>
                    warnings[0] && setMessage({ warn: warnings[0].text, hint: warnings[0].hint }),
            )
            .catch((error) => setMessage({ error: error.message, hint: error.event?.hint }))
            .finally(() => {
                setBusy(null)
                load()
            })
    }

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

// A project, in two rows, or three with a key: › for the one open, its name, in white, and the
// folder it is in, in orange, with its actions on the right; then its key, by when it expires and
// its SHA-256, and where it is kept, darker, both of which a click copies, losing its start when it does not fit; or that it has
// none, or no id, which its credentials are kept by.
function ProjectRow({ row, inert, onCreate, onImport, onRemove }) {
    const { key } = row
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    return (
        <Box flexDirection="column">
            <Box gap={2}>
                <Box ref={ref} flexGrow={1} flexShrink={1} flexBasis={0} gap={1} overflow="hidden">
                    <Text color={theme.brand.text}>{row.open ? '›' : ' '}</Text>
                    <Box flexShrink={0}>
                        <Text color={theme.text.primary} bold wrap="truncate-end">
                            {row.name}
                        </Text>
                    </Box>
                    {row.path && (
                        <Box marginLeft={1}>
                            <PathLabel
                                path={row.path}
                                width={Math.max(0, width - row.name.length - 5)}
                                muted
                                color={palette.orange}
                            />
                        </Box>
                    )}
                </Box>
                <Box flexShrink={0} gap={2}>
                    {key ? (
                        <Button
                            id={`remove-${row.id}`}
                            label="Remove"
                            variant="link"
                            inert={inert}
                            onPress={onRemove}
                        />
                    ) : (
                        row.id && (
                            <>
                                <Button
                                    id={`create-${row.id}`}
                                    label="+ Create"
                                    variant="link"
                                    inert={inert}
                                    onPress={onCreate}
                                />
                                <Button
                                    id={`import-${row.id}`}
                                    label="+ Import"
                                    variant="link"
                                    inert={inert}
                                    onPress={onImport}
                                />
                            </>
                        )
                    )}
                </Box>
            </Box>
            <Box marginLeft={2} flexDirection="column">
                {key ? (
                    <>
                        <Box gap={2}>
                            <Box flexShrink={0}>
                                <Text color={theme.text.tertiary}>
                                    Until {key.expires.slice(0, 10)} ·
                                </Text>
                            </Box>
                            <Copyable value={key.sha256} inert={inert}>
                                SHA-256 {key.sha256}
                            </Copyable>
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
                    <Text color={theme.text.disabled}>
                        No keystore: its release builds cannot be signed.
                    </Text>
                ) : (
                    <Text color={theme.status.warning} wrap="truncate-end">
                        No id in its uno.config.json, which its credentials are kept by.
                    </Text>
                )}
            </Box>
        </Box>
    )
}
