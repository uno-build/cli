import { basename } from 'node:path'
import { apiKeyOptions } from '../../commands/credentials/args.mjs'
import { tildePath } from '../paths.js'
import {
    KEYSTORE,
    CERTIFICATE,
    PROFILE,
    API_KEY,
    SERVICE_ACCOUNT_KEY,
    DISTRIBUTION_LABELS,
    CERTIFICATE_ARGS,
    createCertificateArgs,
    freeDistributions,
    creatableDistributions,
    createProfileArgs,
    importProfileArgs,
    API_KEY_ARGS,
    retryApiKeyArgs,
    SERVICE_ACCOUNT_KEY_ARGS,
    removeCertificateArgs,
    removeApiKeyArgs,
    removeServiceKeyArgs,
    removeProfileArgs,
    exportArgs,
    IMPORT_ARGS,
    importCredential,
    removeArgs,
    staleNote,
    projectRows,
    profileProjects,
    TEAM_KEYS_PAGE,
    keysPage,
    certificateTeams,
    CERTIFICATE_KINDS,
} from '../credentials.js'
import { useEffect, useRef, useState } from 'react'
import { Box, Text, useBoxMetrics } from 'ink'
import { keptCertificates } from '../../commands/credentials/ios/certificate.mjs'
import { keptProfiles } from '../../commands/credentials/ios/profile.mjs'
import { certificateUrl, profileUrl } from '../../lib/apple.js'
import { openBrowser } from '../../lib/browser.js'
import { runUno } from '../runner.js'
import { PLACES, SECTIONS } from '../places.js'
import { dateText } from '../events.js'
import { theme } from '../theme.js'
import { Button } from './Button.jsx'
import { PathLabel } from './PathLabel.jsx'
import { PathLink } from './PathLink.jsx'
import { QuestionsDialog } from './QuestionsDialog.jsx'
import { Rule } from './Rule.jsx'
import { Selectable, SelectableCell } from './Selectable.jsx'
import { Sentence } from './Sentence.jsx'
import { Tab, Tabs } from './Tab.jsx'
import { Table } from './Table.jsx'

// The tab of the credentials of Account, under a row of tabs of its own with a line under it, one
// for each platform: ios and android, each with another row. Android has keystores, every project
// and its keystore (see AndroidKeys), and google service account key, the keys that upload to Google
// Play (see ServiceAccountKeys). iOS has provisioning profiles, every project and its profiles
// (see IosProfiles), certificates, those of the account (see Certificates), and app store connect
// api key, the team keys of the account (see ApiKeys). dir: the folder open, a project or not. onModal: called
// with true while a dialog is open over it, and false after.
// to: where it opens, { platform, section }, like the key of App Store Connect that Submit lacks.
export function CredentialsTab({ dir, to, inert = false, onModal }) {
    const [platform, setPlatform] = useState(to?.platform ?? 'ios')
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
            <Tabs>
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
            </Tabs>
            <Rule marginX={1} />
            {platform === 'android' ? (
                <Android dir={dir} section={to?.section} inert={inert} onModal={onModal} />
            ) : (
                <Ios dir={dir} section={to?.section} inert={inert} onModal={onModal} />
            )}
        </Box>
    )
}

// A row of tabs with a line under it, and the one chosen under them: the sections of a platform in
// SECTIONS (see places.js), each drawn by render[its id], given go, which opens the one of a place.
// initial: the id of the one it opens on, or the first. A section without render throws, so that
// SECTIONS and what draws it do not drift apart.
function Sections({ platform, render, initial, inert }) {
    const sections = SECTIONS[platform].map((place) => {
        if (!render[place.section]) throw new Error(`No section ${place.section} for ${platform}`)
        return { id: place.section, label: place.label, render: render[place.section] }
    })
    const [chosen, setChosen] = useState(
        sections.some((section) => section.id === initial) ? initial : sections[0].id,
    )
    const section = sections.find((section) => section.id === chosen)
    const go = (place) => setChosen(place.section)
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
            <Tabs>
                {sections.map((section) => (
                    <Tab
                        key={section.id}
                        label={section.label}
                        active={section.id === chosen}
                        onSelect={() => setChosen(section.id)}
                        inert={inert}
                    />
                ))}
            </Tabs>
            <Rule marginX={1} />
            <Box
                flexGrow={1}
                flexBasis={0}
                flexDirection="column"
                paddingX={2}
                paddingY={1}
                overflow="hidden"
            >
                {section.render(go)}
            </Box>
        </Box>
    )
}

// The sections of a platform, from SECTIONS (see places.js), each drawn by its id. go opens another
// section, given its place.
function Android({ dir, section, inert, onModal }) {
    const render = {
        [PLACES.androidKeystores.section]: () => (
            <AndroidKeys dir={dir} inert={inert} onModal={onModal} />
        ),
        [PLACES.serviceAccountKey.section]: () => (
            <ServiceAccountKeys inert={inert} onModal={onModal} />
        ),
    }
    return <Sections platform="android" render={render} initial={section} inert={inert} />
}

function Ios({ dir, section, inert, onModal }) {
    const render = {
        [PLACES.iosProfiles.section]: (go) => (
            <IosProfiles
                dir={dir}
                inert={inert}
                onModal={onModal}
                onCertificates={() => go(PLACES.iosCertificates)}
            />
        ),
        [PLACES.iosCertificates.section]: (go) => (
            <Certificates
                inert={inert}
                onModal={onModal}
                onApiKeys={() => go(PLACES.appStoreConnectKey)}
            />
        ),
        [PLACES.appStoreConnectKey.section]: () => <ApiKeys inert={inert} onModal={onModal} />,
    }
    return <Sections platform="ios" render={render} initial={section} inert={inert} />
}

// What the lists of credentials share: what they read with uno credentials, which load gives, the
// action running, what it said, or setMessage, and the dialog open, which onModal hears of. act runs an action of
// uno credentials, with what it says under the list, and then reads the list again. refine, when given, reads it
// again after load, to replace what load gave at once with what takes longer, like what Apple says: it resolves with
// { data, warnings }, and a warning, as when Apple cannot be reached, leaves note, which says that the list is
// without what Apple says.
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

    // env: variables for the command, like a password. onError, when given, hears an error first, and
    // says with true that it took it, like by asking again; onResult hears the result, instead of the
    // first warning being said; and again, true by default, reads the list again after, which an
    // action that changes nothing, like export, leaves.
    const act = (text, args, { env, onError, onResult, again = true } = {}) => {
        setDialog(null)
        setBusy(text)
        setMessage(null)
        runUno(args, { env })
            .then(({ data, warnings }) =>
                onResult
                    ? onResult(data)
                    : warnings[0] && setMessage({ warn: warnings[0].text, hint: warnings[0].hint }),
            )
            .catch(
                (error) =>
                    onError?.(error) ||
                    setMessage({ error: error.message, hint: error.event?.hint }),
            )
            .finally(() => {
                setBusy(null)
                if (again) reload()
            })
    }
    // Exports a credential with uno credentials, of the type of args, into the folder dir, and says
    // where its copy is (see Exported).
    const exportTo = (text, args, id, dir) =>
        act(text, [...args, '--action', 'export', '--id', id, '--dir', dir], {
            onResult: (exported) => setMessage({ exported }),
            again: false,
        })
    return { data, note, busy, message, setMessage, dialog, setDialog, act, exportTo }
}

// Under a list: that it is without what Apple says, when it did not answer (see staleNote), the action
// running, and what uno credentials said, an error in red or a warning,
// with its hint, or where it exported one (see Exported), which a drag selects (see Selectable).
// inert: it is not selected, and its links take no clicks.
function Status({ busy, message, note, inert }) {
    const said = message?.error ?? message?.warn
    return (
        <>
            {note && <Selectable lines={[{ text: note, color: theme.text.tertiary }]} />}
            {busy && <Selectable lines={[{ text: `${busy}…`, color: theme.text.tertiary }]} />}
            {message?.exported && <Exported exported={message.exported} inert={inert} />}
            {said && message.link ? (
                <Box flexWrap="wrap">
                    <Selectable
                        inert={inert}
                        lines={[{ text: `${said} `, color: theme.status.danger }]}
                    />
                    <Button
                        label={message.link.label}
                        onPress={message.link.onPress}
                        variant="link"
                        focusable={false}
                        inert={inert}
                    />
                    <Selectable inert={inert} lines={[{ text: '.', color: theme.status.danger }]} />
                </Box>
            ) : (
                said && (
                    <>
                        <Selectable
                            wrap="wrap"
                            inert={inert}
                            lines={[
                                {
                                    text: said,
                                    color: message.error
                                        ? theme.status.danger
                                        : theme.status.warning,
                                },
                            ]}
                        />
                        {message.hint && <Sentence inert={inert} parts={[message.hint]} />}
                    </>
                )
            )}
        </>
    )
}

// Where uno credentials exported a credential: its copy, as a link that shows it in its folder (see
// PathLink), and under it its password, when it has one, and the issuer id of a key of App Store
// Connect, which its .p8 does not have and import asks.
function Exported({ exported, inert }) {
    return (
        <Box flexDirection="column">
            <Box>
                <Selectable
                    inert={inert}
                    lines={[{ text: '✔ Exported to ', color: theme.status.success }]}
                />
                <SelectableCell value={exported.file} inert={inert} flexShrink={1}>
                    <PathLink
                        label={tildePath(exported.file)}
                        file={exported.file}
                        inert={inert}
                        color={theme.text.primary}
                    />
                </SelectableCell>
            </Box>
            {exported.passwordFile && (
                <Box>
                    <Selectable
                        inert={inert}
                        lines={[{ text: ' with its password in ', color: theme.text.tertiary }]}
                    />
                    <SelectableCell value={exported.passwordFile} inert={inert} flexShrink={1}>
                        <PathLink
                            label={basename(exported.passwordFile)}
                            file={exported.passwordFile}
                            inert={inert}
                            color={theme.text.primary}
                        />
                    </SelectableCell>
                </Box>
            )}
            {exported.type === 'apple.api-key' && (
                <Selectable
                    inert={inert}
                    lines={[
                        {
                            text: ` Its issuer id, which import asks: ${exported.issuerId}`,
                            color: theme.text.tertiary,
                        },
                    ]}
                />
            )}
        </Box>
    )
}

// The header of a project in its group: its name, in orange, and after it the folder it is in, in
// white, losing its start when it does not fit (see FittedPath).
function projectHeader(row) {
    return [
        { text: row.name, color: theme.highlight, bold: true },
        row.path && { node: <FittedPath path={row.path} />, value: row.path },
    ].filter(Boolean)
}

// The path of a folder in the width it is given, all of it in white (see PathLabel).
function FittedPath({ path }) {
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    return (
        <Box ref={ref} flexGrow={1} minWidth={0} overflow="hidden">
            <PathLabel path={path} width={width} muted color={theme.text.primary} />
        </Box>
    )
}

// What a project without an id says, which its credentials are kept by.
function NoId() {
    return (
        <Selectable
            lines={[
                {
                    text: 'No id in its uno.config.json, which its credentials are kept by.',
                    color: theme.status.warning,
                },
            ]}
        />
    )
}

// The projects and their upload keys, in a table (see Table): a project, and its keystore, by when
// it expires and the SHA-256 of its upload key, which the Play Console shows as the Upload key certificate in App
// integrity; or that it has none, with + create and + import under it, or no id. Export asks
// where its copy goes, with its password (see exportArgs), Remove asks first, and
// + import asks the keystore and its password. What uno credentials says goes under them: an error
// in red, or the warning of a key made, to keep a copy.
function AndroidKeys({ dir, inert, onModal }) {
    const {
        data: keys,
        busy,
        message,
        dialog,
        setDialog,
        act: run,
        exportTo,
    } = useCredentials(
        () => runUno([...KEYSTORE, '--action', 'list', '--all']).then(({ data }) => data.keystores),
        onModal,
    )
    const act = (text, args, options) => run(text, [...KEYSTORE, ...args], options)

    const quiet = inert || busy !== null || dialog !== null
    const rows = keys ? projectRows(keys, dir) : []
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            {keys === null && !message?.error ? (
                <Selectable lines={[{ text: 'Reading the keys…', color: theme.text.tertiary }]} />
            ) : rows.length === 0 ? (
                <Selectable lines={[{ text: 'No projects yet.', color: theme.text.tertiary }]} />
            ) : (
                <Table
                    inert={quiet}
                    columns={[
                        { title: 'Expires', width: 10 },
                        { title: 'Upload key SHA-256', width: 95 },
                    ]}
                    groups={rows.map((row) => ({
                        key: row.id ?? row.path,
                        header: projectHeader(row),
                        rows: row.key
                            ? [
                                  {
                                      key: 'keystore',
                                      cells: [
                                          { text: dateText(row.key.expires, { time: false }) },
                                          { text: row.key.sha256 },
                                      ],
                                      exportId: `export-${row.id}`,
                                      onExport: () => setDialog({ export: row }),
                                      removeId: `remove-${row.id}`,
                                      onRemove: () => setDialog({ remove: row }),
                                  },
                              ]
                            : [],
                        empty: !row.id && <NoId />,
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
                                            '--project',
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
                    onSubmit={(answers) => {
                        const { args, env } = importCredential(KEYSTORE, answers, dialog.import.id)
                        run(`Importing the keystore of ${dialog.import.name}`, args, { env })
                    }}
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.export && (
                <QuestionsDialog
                    ARGS={exportArgs()}
                    title="Export keystore"
                    note={dialog.export.name}
                    onSubmit={({ dir }) =>
                        exportTo(
                            `Exporting the keystore of ${dialog.export.name}`,
                            KEYSTORE,
                            dialog.export.key.id,
                            dir,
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
                                  dialog.remove.key.id,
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
// expire, their id in Apple, or Revoked (see certificateIdCell), and their SHA-1.
// + create, under them, asks the kind and the team whose key has Apple make it, or says to import a
// key first; + import asks the .p12 and its password, export where its copy goes, and remove asks first.
function Certificates({ inert, onModal, onApiKeys }) {
    const {
        data: certificates,
        note,
        busy,
        message,
        setMessage,
        dialog,
        setDialog,
        act,
        exportTo,
    } = useCredentials(
        async () => keptCertificates(),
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
            error: 'To create a certificate you need an',
            link: { label: PLACES.appStoreConnectKey.label, onPress: onApiKeys },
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
                <Selectable
                    lines={[{ text: 'Reading the certificates…', color: theme.text.tertiary }]}
                />
            ) : certificates?.length === 0 ? (
                <>
                    <Selectable
                        wrap="wrap"
                        lines={[
                            {
                                text: 'No certificates: the device builds can only be signed by Xcode.',
                                color: theme.text.disabled,
                            },
                        ]}
                    />
                    <Box>{buttons}</Box>
                </>
            ) : (
                <Table
                    inert={quiet}
                    footer={buttons}
                    columns={[
                        { title: 'Kind', width: 12 },
                        { title: 'Expires', width: 10 },
                        { title: 'Certificate id', width: 14 },
                        { title: 'SHA-1', width: 40 },
                    ]}
                    groups={certificateTeams(certificates ?? []).map((team) => ({
                        key: team.id,
                        header: [
                            { text: team.name ?? team.id, color: theme.highlight, bold: true },
                            team.name && { text: team.id, color: theme.text.primary },
                        ].filter(Boolean),
                        rows: team.certificates.map((certificate) => ({
                            key: certificate.id,
                            cells: [
                                {
                                    text: CERTIFICATE_KINDS[certificate.kind] ?? certificate.name,
                                },
                                { text: dateText(certificate.expires, { time: false }) },
                                certificateIdCell(
                                    { id: certificate.appleId, status: certificate.status },
                                    quiet,
                                ),
                                { text: certificate.sha1 },
                            ],
                            exportId: `export-${certificate.id}`,
                            onExport: () => setDialog({ export: certificate }),
                            removeId: `remove-${certificate.id}`,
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
                    onSubmit={(answers) => {
                        const { args, env } = importCredential(CERTIFICATE, answers)
                        act('Importing the certificate', args, { env })
                    }}
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.export && (
                <QuestionsDialog
                    ARGS={exportArgs()}
                    title="Export certificate"
                    note={dialog.export.name}
                    onSubmit={({ dir }) =>
                        exportTo(
                            `Exporting the certificate ${dialog.export.name}`,
                            CERTIFICATE,
                            dialog.export.id,
                            dir,
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.remove && (
                <QuestionsDialog
                    ARGS={removeCertificateArgs(dialog.remove)}
                    title="Remove certificate"
                    onSubmit={({ remove }) =>
                        remove === 'delete'
                            ? act(`Deleting the certificate ${dialog.remove.name}`, [
                                  ...CERTIFICATE,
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

// The team keys of App Store Connect, one for each team, like the certificates (see Certificates),
// in a table (see Table): each by its key id, a link to the team keys in App Store Connect (see
// TEAM_KEYS_PAGE), its team, as uno found it in Apple, or a dash, the issuer
// id of its team, and when it was added. + import, under them, asks the .p8 and the issuer id, and its key id only when the name of the .p8
// does not have it, or when App Store Connect did not take it; export asks where its copy goes, and remove asks first.
function ApiKeys({ inert, onModal }) {
    const {
        data: keys,
        busy,
        message,
        dialog,
        setDialog,
        act,
        exportTo,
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
                <Selectable lines={[{ text: 'Reading the keys…', color: theme.text.tertiary }]} />
            ) : keys?.length === 0 ? (
                <>
                    <Box flexDirection="column">
                        <Selectable
                            lines={[
                                {
                                    text: 'No keys yet. To create one:',
                                    color: theme.text.secondary,
                                },
                            ]}
                        />
                        <Box>
                            <Selectable
                                lines={[
                                    {
                                        text: '  1. Go to App Store Connect: ',
                                        color: theme.text.secondary,
                                    },
                                ]}
                            />
                            <Button
                                variant="url"
                                label="https://appstoreconnect.apple.com"
                                focusable={false}
                                inert={quiet}
                                onPress={() => openBrowser('https://appstoreconnect.apple.com')}
                            />
                        </Box>
                        <Steps
                            lines={[
                                [
                                    '  2. Open ',
                                    ['Users and Access'],
                                    ' → ',
                                    ['Integrations'],
                                    ' → ',
                                    ['App Store Connect API'],
                                    '.',
                                ],
                                [
                                    '  3. Under ',
                                    ['Team Keys'],
                                    ', generate a key with ',
                                    ['Admin'],
                                    ' access.',
                                ],
                                ['  4. Download its .p8. Apple lets you download it only once.'],
                            ]}
                        />
                    </Box>
                    <Box>{importButton}</Box>
                </>
            ) : (
                <Table
                    inert={quiet}
                    footer={importButton}
                    columns={[
                        { title: 'Key id', width: 10 },
                        { title: 'Team', width: 10 },
                        { title: 'Issuer', width: 36 },
                        { title: 'Added', width: 10 },
                    ]}
                    groups={[
                        {
                            key: 'keys',
                            rows: (keys ?? []).map((key) => ({
                                key: key.id,
                                cells: [
                                    {
                                        value: key.keyId,
                                        node: (
                                            <Button
                                                variant="url"
                                                label={key.keyId}
                                                focusable={false}
                                                inert={quiet}
                                                onPress={() => openBrowser(TEAM_KEYS_PAGE)}
                                            />
                                        ),
                                    },
                                    key.team
                                        ? { text: key.team }
                                        : { text: '–', color: theme.text.disabled, value: '' },
                                    { text: key.issuerId },
                                    { text: dateText(key.created, { time: false }) },
                                ],
                                exportId: `export-${key.id}`,
                                onExport: () => setDialog({ export: key }),
                                removeId: `remove-${key.id}`,
                                onRemove: () => setDialog({ remove: key }),
                            })),
                        },
                    ]}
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
                            importCredential(API_KEY, args).args,
                            {
                                // Apple did not take it: the key id taken from the name of the file,
                                // or the issuer id, is not that of the key, so they are asked again.
                                onError: (error) =>
                                    error.event?.code === 'key_rejected' &&
                                    (setDialog({ import: true, retry: args }), true),
                            },
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.export && (
                <QuestionsDialog
                    ARGS={exportArgs()}
                    title="Export App Store Connect API key"
                    note={dialog.export.keyId}
                    onSubmit={({ dir }) =>
                        exportTo(
                            `Exporting the key ${dialog.export.keyId}`,
                            API_KEY,
                            dialog.export.id,
                            dir,
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.remove && (
                <QuestionsDialog
                    ARGS={removeApiKeyArgs(dialog.remove)}
                    title="Remove App Store Connect API key"
                    onSubmit={({ remove }) =>
                        remove === 'delete'
                            ? act(`Deleting the key ${dialog.remove.keyId}`, [
                                  ...API_KEY,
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

// The keys of the Google service accounts, one for each service account, like the keys of App Store
// Connect (see ApiKeys), in a table (see Table): each by the email of its service account, the id of
// the key, its first 12 digits, as Google Cloud shows it, a link to the keys of its service account
// there (see keysPage), and when it was added. + import, under
// them, asks the .json, which Google is asked to take; export asks where its copy goes, and remove
// asks first.
function ServiceAccountKeys({ inert, onModal }) {
    const {
        data: keys,
        busy,
        message,
        dialog,
        setDialog,
        act,
        exportTo,
    } = useCredentials(
        () =>
            runUno([...SERVICE_ACCOUNT_KEY, '--action', 'list']).then(
                ({ data }) => data.serviceAccountKeys,
            ),
        onModal,
    )
    const quiet = inert || busy !== null || dialog !== null
    const importButton = (
        <Button
            id="import-service-account-key"
            label="+ Import"
            variant="tinted"
            inert={quiet}
            onPress={() => setDialog({ import: true })}
        />
    )
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            {keys === null && !message?.error ? (
                <Selectable lines={[{ text: 'Reading the keys…', color: theme.text.tertiary }]} />
            ) : keys?.length === 0 ? (
                <>
                    <Box flexDirection="column">
                        <Selectable
                            lines={[
                                {
                                    text: 'No keys yet. To create one:',
                                    color: theme.text.secondary,
                                },
                            ]}
                        />
                        <Box>
                            <Selectable
                                lines={[
                                    {
                                        text: '  1. Go to Google Cloud: ',
                                        color: theme.text.secondary,
                                    },
                                ]}
                            />
                            <Button
                                variant="url"
                                label="https://console.cloud.google.com"
                                focusable={false}
                                inert={quiet}
                                onPress={() => openBrowser('https://console.cloud.google.com')}
                            />
                            <Selectable
                                lines={[
                                    {
                                        text: ', and choose or create a project.',
                                        color: theme.text.secondary,
                                    },
                                ]}
                            />
                        </Box>
                        <Steps
                            lines={[
                                [
                                    '  2. Open ',
                                    ['IAM & Admin'],
                                    ' → ',
                                    ['Service Accounts'],
                                    ' → ',
                                    ['Create service account'],
                                    ', name it, and copy its ',
                                    ['Email'],
                                    '.',
                                ],
                                [
                                    '  3. In its ',
                                    ['⋮'],
                                    ' → ',
                                    ['Manage keys'],
                                    ' → ',
                                    ['Add key'],
                                    ' → ',
                                    ['Create new key'],
                                    ' → ',
                                    ['JSON'],
                                    '. It downloads its .json.',
                                ],
                                [
                                    '  4. Open ',
                                    ['APIs & Services'],
                                    ' → ',
                                    ['Library'],
                                    ' → ',
                                    ['Google Play Android Developer API'],
                                    ' → ',
                                    ['Enable'],
                                    '.',
                                ],
                            ]}
                        />
                        <Box>
                            <Selectable
                                lines={[
                                    {
                                        text: '  5. Go to Google Play Console: ',
                                        color: theme.text.secondary,
                                    },
                                ]}
                            />
                            <Button
                                variant="url"
                                label="https://play.google.com/console"
                                focusable={false}
                                inert={quiet}
                                onPress={() => openBrowser('https://play.google.com/console')}
                            />
                        </Box>
                        <Steps
                            lines={[
                                [
                                    '  6. Open ',
                                    ['Users and permissions'],
                                    ' → ',
                                    ['Invite new users'],
                                    ', paste the ',
                                    ['Email'],
                                    ', and in ',
                                    ['App permissions'],
                                    ' add your app with ',
                                    ['Releases'],
                                    ', ',
                                    ['Draft apps'],
                                    ' and ',
                                    ['Store presence'],
                                    '.',
                                ],
                            ]}
                        />
                    </Box>
                    <Box>{importButton}</Box>
                </>
            ) : (
                <Table
                    inert={quiet}
                    footer={importButton}
                    columns={[
                        // As wide as the longest email, which goes up to 85 characters.
                        {
                            title: 'Service account',
                            width: Math.max(
                                'Service account'.length,
                                ...(keys ?? []).map((key) => key.email.length),
                            ),
                        },
                        { title: 'Key id', width: 12 },
                        { title: 'Added', width: 10 },
                    ]}
                    groups={[
                        {
                            key: 'keys',
                            rows: (keys ?? []).map((key) => ({
                                key: key.id,
                                cells: [
                                    { text: key.email, color: theme.highlight, bold: true },
                                    {
                                        value: key.keyId,
                                        node: (
                                            <Button
                                                variant="url"
                                                label={key.keyId.slice(0, 12)}
                                                focusable={false}
                                                inert={quiet}
                                                onPress={() => openBrowser(keysPage(key))}
                                            />
                                        ),
                                    },
                                    { text: dateText(key.created, { time: false }) },
                                ],
                                exportId: `export-${key.id}`,
                                onExport: () => setDialog({ export: key }),
                                removeId: `remove-${key.id}`,
                                onRemove: () => setDialog({ remove: key }),
                            })),
                        },
                    ]}
                />
            )}

            <Status busy={busy} message={message} inert={inert || dialog !== null} />

            {dialog?.import && (
                <QuestionsDialog
                    ARGS={SERVICE_ACCOUNT_KEY_ARGS}
                    title="Import Google service account key"
                    onSubmit={(answers) =>
                        act(
                            'Checking the key with Google',
                            importCredential(SERVICE_ACCOUNT_KEY, answers).args,
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.export && (
                <QuestionsDialog
                    ARGS={exportArgs()}
                    title="Export Google service account key"
                    note={dialog.export.email}
                    onSubmit={({ dir }) =>
                        exportTo(
                            `Exporting the key of ${dialog.export.email}`,
                            SERVICE_ACCOUNT_KEY,
                            dialog.export.id,
                            dir,
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.remove && (
                <QuestionsDialog
                    ARGS={removeServiceKeyArgs(dialog.remove)}
                    title="Remove Google service account key"
                    onSubmit={({ remove }) =>
                        remove === 'delete'
                            ? act(`Deleting the key of ${dialog.remove.email}`, [
                                  ...SERVICE_ACCOUNT_KEY,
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
        return {
            text: status === 'invalid' ? 'Invalid' : 'Deleted',
            color: theme.status.danger,
            value,
        }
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
// or that it has none, or no id. + create and + import, under them while it lacks the profile of a
// distribution (see freeDistributions), and until one is removed once it has them all: + import asks
// a profile, whose distribution it says; export asks where its copy goes, and remove asks first.
function IosProfiles({ dir, inert, onModal, onCertificates }) {
    // The profiles as uno keeps them first, at once, and then with what Apple says of them.
    const { data, note, busy, message, setMessage, dialog, setDialog, act, exportTo } =
        useCredentials(
            async () => ({ profiles: keptProfiles() }),
            onModal,
            () =>
                runUno([...PROFILE, '--action', 'list', '--all']).then(({ data, warnings }) => ({
                    data: { profiles: data.profiles },
                    warnings,
                })),
        )
    // The distributions are found when it is pressed, so that a certificate made in its tab counts.
    // Without any, it says a profile needs a certificate.
    const create = (row) => {
        const distributions = creatableDistributions(row)
        if (distributions.length > 0) return setDialog({ create: { row, distributions } })
        setMessage({
            error: 'To create a profile you need a certificate. Create or import one in',
            link: { label: PLACES.iosCertificates.label, onPress: onCertificates },
        })
    }
    const quiet = inert || busy !== null || dialog !== null
    const rows = data ? profileProjects(data.profiles, dir) : []
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" gap={1} overflow="hidden">
            {data === null && !message?.error ? (
                <Selectable
                    lines={[{ text: 'Reading the profiles…', color: theme.text.tertiary }]}
                />
            ) : rows.length === 0 ? (
                <Selectable lines={[{ text: 'No projects yet.', color: theme.text.tertiary }]} />
            ) : (
                <Table
                    inert={quiet}
                    columns={[
                        { title: 'Profile', width: 11 },
                        { title: 'Expires', width: 10 },
                        { title: 'Devices', width: 7 },
                        { title: 'Team', width: 10 },
                        { title: 'Profile id', width: 10 },
                        { title: 'Certificate id', width: 20 },
                    ]}
                    groups={rows.map((row) => ({
                        key: row.id ?? row.path,
                        header: projectHeader(row),
                        rows: (row.key?.profiles ?? []).map((profile) => {
                            const devices =
                                profile.distribution === 'app-development' ||
                                profile.distribution === 'ad-hoc'
                            return {
                                key: profile.id,
                                cells: [
                                    { text: DISTRIBUTION_LABELS[profile.distribution] },
                                    { text: dateText(profile.expires, { time: false }) },
                                    devices
                                        ? { text: String(profile.devices.length) }
                                        : { text: '–', color: theme.text.disabled, value: '' },
                                    { text: profile.team },
                                    profileIdCell(
                                        { id: profile.appleId, status: profile.status },
                                        quiet,
                                    ),
                                    certificateIdCell(
                                        {
                                            id: profile.certificateAppleId,
                                            status: profile.certificateStatus,
                                            imported: Boolean(profile.certificate),
                                        },
                                        quiet,
                                    ),
                                ],
                                exportId: `export-${profile.id}`,
                                onExport: () => setDialog({ export: { row, profile } }),
                                removeId: `remove-${profile.id}`,
                                onRemove: () => setDialog({ remove: { row, profile } }),
                            }
                        }),
                        empty: !row.id && <NoId />,
                        footer: row.id && freeDistributions(row).length > 0 && (
                            <>
                                <Button
                                    id={`create-profile-${row.id}`}
                                    label="+ Create"
                                    variant="tinted"
                                    inert={quiet}
                                    onPress={() => create(row)}
                                />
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
                    ARGS={createProfileArgs(dialog.create.distributions, dialog.create.row.path)}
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
                                '--certificate',
                                args.certificate,
                                '--project',
                                dialog.create.row.id,
                            ],
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.export && (
                <QuestionsDialog
                    ARGS={exportArgs()}
                    title="Export provisioning profile"
                    note={dialog.export.row.name}
                    onSubmit={({ dir }) =>
                        exportTo(
                            `Exporting the ${DISTRIBUTION_LABELS[dialog.export.profile.distribution]} profile of ${dialog.export.row.name}`,
                            PROFILE,
                            dialog.export.profile.id,
                            dir,
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.import && (
                <QuestionsDialog
                    ARGS={importProfileArgs(dialog.import.path)}
                    title="Import provisioning profile"
                    note={dialog.import.name}
                    onSubmit={(answers) =>
                        act(
                            `Importing the provisioning profile of ${dialog.import.name}`,
                            importCredential(PROFILE, answers, dialog.import.id).args,
                        )
                    }
                    onCancel={() => setDialog(null)}
                />
            )}
            {dialog?.remove && (
                <QuestionsDialog
                    ARGS={removeProfileArgs(dialog.remove.profile, dialog.remove.row)}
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
                                      '--id',
                                      dialog.remove.profile.id,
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

// Numbered steps, each a list of pieces, a string in grey, or [text], a place of the web, in white;
// the first piece starts with its number, like '  2. ', and what wraps goes under the text, not
// under the number.
function Steps({ lines }) {
    return (
        <Box flexDirection="column">
            {lines.map((pieces, i) => {
                const [, number, rest] = pieces[0].match(/^(\s*\d+\.\s)(.*)$/s)
                return (
                    <Box key={i}>
                        <Selectable
                            flexShrink={0}
                            lines={[{ text: number, color: theme.text.secondary }]}
                        />
                        <Selectable
                            wrap="wrap"
                            flexShrink={1}
                            lines={[
                                {
                                    pieces: [rest, ...pieces.slice(1)].map((piece) =>
                                        Array.isArray(piece)
                                            ? { text: piece[0], color: theme.text.primary }
                                            : { text: piece, color: theme.text.secondary },
                                    ),
                                },
                            ]}
                        />
                    </Box>
                )
            })}
        </Box>
    )
}
