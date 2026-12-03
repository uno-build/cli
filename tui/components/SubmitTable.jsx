import { existsSync } from 'node:fs'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Box, Text, useBoxMetrics } from 'ink'
import { savedApiKeys, savedServiceAccountKeys } from '../../lib/credentials.js'
import { isProvisional } from '../../lib/app-id.js'
import { projectBundleId } from '../../lib/apple.js'
import { projectPackageName } from '../../lib/google.js'
import { openBrowser } from '../../lib/browser.js'
import { canReveal, reveal } from '../reveal.js'
import { runUno } from '../runner.js'
import { PLACES, errorPlace, storeKeyPlace } from '../places.js'
import { dateText } from '../events.js'
import { theme } from '../theme.js'
import { builtFile, placeLink, resultOf, shownPath, sizeOf } from './BuildTable.jsx'
import { Spinner } from './DeviceList.jsx'
import { JobList, LIST_CHROME, ROWS } from './JobList.jsx'
import { Rule } from './Rule.jsx'
import { Selectable } from './Selectable.jsx'
import { Sentence } from './Sentence.jsx'
import { Tab, Tabs } from './Tab.jsx'

// The columns of what goes to a store, on its first row, each with its width, which takes 2 for the
// space between it and the next: the status on the left, and on the right the version and the
// build number, which the store takes once for each version, aligned to its right, like the
// actions under it, as the time of a build is (see BuildTable). The platform is the tab it is in,
// which says the store too. The last column, with no title, has the action of a pending build, like
// Submit, empty for the builds that App Store Connect has, wide enough for Submit or Cancel to
// stand apart from the build number.
const COLUMNS = [
    { name: 'status', title: 'STATUS', width: 15 },
    { name: 'version', title: 'VERSION', width: 14 },
    { name: 'build', title: 'BUILD', width: 9, right: true },
    { name: 'action', title: '', width: 14, right: true },
]
// The tabs of the platforms, in their order, by their store.
const PLATFORMS = [
    { value: 'ios', label: 'App Store (iOS)' },
    { value: 'android', label: 'Play Store (Android)' },
]
// The actions of a row, in the order of Tab: of a build that App Store Connect has, its version, a
// link to its page there; of a pending build, the one of its column, the link of its file, on the
// left of its second row, and the rest on the right of it (see actionsOf).
const ACTIONS = ['version', 'action', 'reveal', 'key', 'log']

// The step of uno submit that waits for Apple to process the build (see commands/submit/ios.mjs).
const PROCESSING = 'Processing by Apple'

// What the store of a platform has of the app of a project, App Store Connect or Google Play, by the
// platform and the folder of the project: { data, error, loading, ended, at }, data being the result
// of uno submit --action list, error the event of its error, ended the uploads that had ended when it
// asked, and at when it answered. Kept for the TUI, so that the tab shows what it knew while it asks
// again.
const UPLOADED = new Map()
// How long what the store said holds when the tab opens again.
const UPLOADED_FOR = 60_000

// What the build that goes to the store of a platform is doing: building, being
// uploaded, processed or cancelled, uploaded, blocked, as App Store Connect would not take it (see
// blockedBy), failed or cancelled, or ready to submit. upload is the
// last upload of the platform when it is of this build.
function stateOf(build, context) {
    const { submits } = context
    if (build.command) return { name: 'building' }
    const last = submits.find((target) => target.key === build.store)
    const upload = last?.build === build.key ? last : undefined
    if (upload?.command) {
        if (upload.status === 'stopping') return { name: 'cancelling', upload }
        return { name: upload.command.step === PROCESSING ? 'processing' : 'uploading', upload }
    }
    if (upload?.status === 'exited') return { name: 'uploaded', upload }
    const blocked = blockedBy(build, context)
    if (blocked) return { name: 'blocked', upload, reason: blocked }
    // Until the store says what it has, it is not known whether it would take it.
    if (!upload) return { name: context.checking ? 'checking' : 'ready' }
    return { name: upload.status === 'failed' ? 'failed' : 'cancelled', upload }
}

// Whether a version, like 1.10.0, is greater than or the same as another, like 1.9.2, number by number.
function atLeast(version, other) {
    const a = version.split('.').map(Number)
    const b = other.split('.').map(Number)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
    }
    return true
}

// Why the store would not take a build, as what to do instead, from what it has (see
// useUploaded): on iOS, a version of the App Store approved or released that is the same as its own
// or greater, which closes its version for new builds, or its build number for its version, which
// App Store Connect takes once; on Android, its build number, the versionCode, which Google Play
// takes once for the app, whatever the version. Undefined when it would, or before the store has said.
function blockedBy(build, { uploaded, versionCodes }) {
    const data = resultOf(build)
    if (build.store === 'android') {
        return versionCodes?.includes(data?.buildNumber)
            ? 'raise build in uno.config.json'
            : undefined
    }
    if (build.store !== 'ios' || !uploaded || !data?.version) return undefined
    const closed = uploaded.find(
        (one) =>
            one.appStore &&
            [...APPROVED, ...RELEASED].includes(one.appStore.state) &&
            atLeast(one.appStore.version, data.version),
    )
    if (closed) return 'raise "version" and "build" in uno.config.json'
    if (
        uploaded.some((one) => one.version === data.version && one.buildNumber === data.buildNumber)
    )
        return 'raise "build" in uno.config.json'
    return undefined
}

// The builds that are pending on a platform, newest first, of the session and of the history of the
// project (see lib/builds.js): those that go to its store, while they build or once built, as long
// as their file is there, and until they are uploaded in the session, which the store has then (see
// SubmitTable). A build that failed or was cancelled is not one.
function pendingBuilds(builds, platform, context) {
    return builds
        .filter((one) => one.store === platform && (one.command || one.status === 'exited'))
        .filter((one) => one.command || existsSync(builtFile(one) ?? ''))
        .filter((one) => stateOf(one, context).name !== 'uploaded')
        .reverse()
}

// What the row of a pending build shows: its mark, its status and its colour, its version and its
// build number, and its
// second row, which is its file, with its size, the step of what it is doing, or why the upload
// failed.
function rowOf(build, context) {
    const { dir } = context
    const state = stateOf(build, context)
    const command = state.upload?.commands?.at(-1)
    const data = resultOf(build)
    const file = builtFile(build)
    const shownFile = file
        ? { file, path: shownPath(dir, file), size: sizeOf(data, file) }
        : { text: '' }
    const spinning = (status, step) => ({
        mark: <Spinner color={theme.highlight} />,
        status,
        color: theme.highlight,
        second: { text: step ?? '', color: theme.text.secondary },
    })
    const shown = (() => {
        switch (state.name) {
            case 'building':
                return spinning('Building…', build.command.step)
            case 'uploading':
                return spinning('Uploading…', command?.step)
            case 'processing':
                return spinning(
                    'Processing…',
                    'Apple is processing it, which takes up to half an hour',
                )
            case 'cancelling':
                return spinning('Cancelling…', command?.step)
            case 'checking':
                return { ...spinning('Checking…'), color: theme.text.secondary, second: shownFile }
            case 'failed':
                return {
                    mark: <Text color={theme.status.danger}>✖</Text>,
                    status: 'Failed',
                    color: theme.status.danger,
                    second: {
                        text: command?.error?.message ?? command?.failure ?? '',
                        color: theme.status.danger,
                        link: placeLink(errorPlace(command?.error), context.onAccount),
                    },
                }
            case 'cancelled':
                return {
                    mark: <Text color={theme.text.disabled}>•</Text>,
                    status: 'Cancelled',
                    color: theme.text.tertiary,
                    second: shownFile,
                }
            case 'blocked':
                return {
                    mark: <Text color={theme.highlight}>•</Text>,
                    status: `Can't submit: ${state.reason}`,
                    color: theme.highlight,
                    second: shownFile,
                }
            default:
                return {
                    mark: <Text color={theme.brand.text}>•</Text>,
                    status: 'Ready',
                    color: theme.text.primary,
                    second: shownFile,
                }
        }
    })()
    return {
        mark: shown.mark,
        cells: {
            status: shown.status,
            version: data?.version ?? '—',
            build: data?.buildNumber ?? '—',
            action: '',
        },
        colors: { status: shown.color, version: theme.text.secondary, build: theme.text.secondary },
        second: shown.second,
    }
}

// The actions of a pending build: in its column on the right of its first row, Submit, a tinted
// button like + Build, disabled while another build of the platform uploads, or while the store has
// not said what it has, which says whether it would take it (see blockedBy), which uploads an .ipa to App Store Connect with a team key that uno keeps, or
// an .aab to a track of Google Play with the key of a Google service account, ready, or again after
// it failed or was cancelled, but not when the store would not take it, which its status says
// instead (see rowOf), and Cancel while it uploads, a danger button like Remove; and on the right of
// its second row Import API key (.p8), or Import service account key, instead of Submit, which opens the
// credentials of the account, when uno keeps none, and Log, which opens the last command of the
// build while it builds, and then that of its upload, in the panel of the session. reveal: the link
// of its file (see PathLink), once built.
function actionsOf(build, context) {
    const { hasKey, onSubmit, onCancel, onLogs, onAccount } = context
    const state = stateOf(build, context)
    const last = (state.name === 'building' ? build : state.upload)?.commands?.at(-1)
    const log = last && { label: 'Log', onPress: () => onLogs(last.id) }
    if (state.name === 'building') return { log }
    if (['uploading', 'processing', 'cancelling'].includes(state.name))
        return {
            action: {
                label: 'Cancel',
                variant: 'danger',
                disabled: state.name === 'cancelling',
                onPress: () => onCancel(build.store),
            },
            log,
        }
    const file = builtFile(build)
    const submits = state.name !== 'blocked'
    // One upload of each platform at a time (see ProjectScreen).
    const busy = context.submits.some((target) => target.key === build.store && target.command)
    const keyLabel = build.store === 'ios' ? 'Import API key (.p8)' : 'Import service account key'
    return {
        reveal: file && canReveal() && { onPress: () => reveal(file) },
        action: submits &&
            hasKey && {
                label: 'Submit',
                variant: 'tinted',
                disabled: busy || context.checking,
                onPress: () => onSubmit(build),
            },
        key: submits &&
            !hasKey && { label: keyLabel, onPress: () => onAccount(storeKeyPlace(build.store)) },
        log,
    }
}

// Where a build that App Store Connect has is, as the status of its row and the colour of its mark:
// processed by Apple, or not taken; for the App Store, in review, approved, released or rejected;
// else expired, with a red dot, waiting for its export compliance, or in TestFlight. reason: why it went wrong, for
// the ones that did, which App Store Connect, which the version links to, says more of.
const IN_REVIEW = [
    'WAITING_FOR_REVIEW',
    'IN_REVIEW',
    'READY_FOR_REVIEW',
    'WAITING_FOR_EXPORT_COMPLIANCE',
]
const APPROVED = [
    'ACCEPTED',
    'PENDING_APPLE_RELEASE',
    'PENDING_DEVELOPER_RELEASE',
    'PROCESSING_FOR_DISTRIBUTION',
]
const RELEASED = ['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE']
const REJECTED = ['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']
function uploadedState(build) {
    const dot = (color) => <Text color={color}>•</Text>
    const done = <Text color={theme.status.success}>✔</Text>
    const store = build.appStore?.state
    const failed = <Text color={theme.status.danger}>✖</Text>
    if (build.processing === 'PROCESSING')
        return { mark: dot(theme.highlight), status: 'Processing' }
    if (build.processing === 'FAILED' || build.processing === 'INVALID')
        return {
            mark: failed,
            status: 'Invalid',
            reason: 'Apple did not take it: App Store Connect says why',
        }
    if (RELEASED.includes(store)) return { mark: done, status: 'Released' }
    if (APPROVED.includes(store)) return { mark: done, status: 'Approved' }
    if (IN_REVIEW.includes(store)) return { mark: dot(theme.highlight), status: 'In review' }
    if (REJECTED.includes(store))
        return {
            mark: failed,
            status: 'Rejected',
            reason: 'Rejected in review: App Store Connect says why',
        }
    if (build.expired) return { mark: dot(theme.status.danger), status: 'Expired' }
    if (build.testflight?.internal === 'MISSING_EXPORT_COMPLIANCE')
        return {
            mark: dot(theme.highlight),
            status: 'No compliance',
            reason: 'TestFlight waits for its export compliance',
        }
    return { mark: done, status: 'In TestFlight' }
}

// What the rows of a build that App Store Connect has show: its status, in bold, its version, which
// is a link to it there (see ACTIONS), and its build number; and under them why it went
// wrong, for one that did, or else when it was uploaded.
function uploadedRow(build) {
    const state = uploadedState(build)
    return {
        mark: state.mark,
        cells: {
            status: state.status,
            version: build.version ?? '—',
            build: build.buildNumber,
            action: '',
        },
        colors: { status: theme.text.primary, build: theme.text.secondary },
        bold: ['status'],
        second: state.reason
            ? { text: state.reason, color: theme.highlight }
            : {
                  text: build.uploaded ? `Uploaded ${dateText(build.uploaded)}` : '',
                  color: theme.text.tertiary,
              },
    }
}

// The tracks of Google Play, as the Play Console names them; one of its own goes by its name.
const TRACKS = {
    production: 'Production',
    beta: 'Open testing',
    alpha: 'Closed testing',
    internal: 'Internal testing',
}

// Where a release of Google Play is, as the status of its row and the colour of its mark: released
// to everyone of its track, in production or in testing, rolling out to some of them, halted, or a
// draft, which nobody gets until it is sent from the Play Console.
function releaseState(release) {
    const dot = (color) => <Text color={color}>•</Text>
    const done = <Text color={theme.status.success}>✔</Text>
    switch (release.status) {
        case 'completed':
            return {
                mark: done,
                status: release.track === 'production' ? 'Released' : 'In testing',
            }
        case 'inProgress':
            return { mark: dot(theme.highlight), status: 'Rolling out' }
        case 'halted':
            return { mark: dot(theme.status.danger), status: 'Halted' }
        case 'draft':
            return { mark: dot(theme.text.disabled), status: 'Draft' }
        default:
            return { mark: dot(theme.text.disabled), status: release.status ?? '—' }
    }
}

// What the rows of a release of Google Play show, like those of a build of App Store Connect (see
// uploadedRow): its status, in bold, its version, the versionName that its name has after its
// version code, as the Play Console names it, like 7 (1.1.0), or else its name, and its version
// codes; and under them its track, with the share of its users it reaches while it rolls out.
function releaseRow(release) {
    const state = releaseState(release)
    const share =
        release.userFraction !== null && release.status !== 'completed'
            ? ` · ${Math.round(release.userFraction * 100)}% of users`
            : ''
    return {
        mark: state.mark,
        cells: {
            status: state.status,
            version: release.name?.match(/^\d+ \((.+)\)$/)?.[1] ?? release.name ?? '—',
            build: release.versionCodes.join(', ') || '—',
            action: '',
        },
        colors: { status: theme.text.primary, build: theme.text.secondary },
        bold: ['status'],
        second: {
            text: `${TRACKS[release.track] ?? release.track}${share}`,
            color: theme.text.tertiary,
        },
    }
}

// What goes to a store, under a row of tabs of its own with a line under it, one for each platform,
// App Store (iOS) and Play Store (Android), like the credentials of Account, in one table (see
// JobList) with STATUS, VERSION and BUILD, with no line under it.
// On top, the builds that are pending on the platform, newest first (see pendingBuilds): on iOS, ones
// for the App Store, which Submit uploads to App Store Connect, for TestFlight, with uno submit, and
// on Android AABs, which Submit uploads to internal testing in Google Play, for its testers. The
// first row of each has its mark and its status on the left, and its version and build number on the
// right; the second, its file, relative to the project, as a link that shows it (see PathLink), with
// its size, or what it is doing, or why its upload failed, in red, and on its right its actions (see
// actionsOf). Once uploaded, it is no longer pending, and is one of those that the store has.
// Under them, on iOS, the builds that App Store Connect has of the app, the newest first, with where
// each one is, in bold, and when it was uploaded or why it went wrong, and its version, a link to it
// there, which uno submit --action list gives with a team key (see useUploaded); on Android, the
// releases of the app in each track of Google Play, the newest first, with where each one is and its
// track (see releaseRow), which it gives with the key of a Google service account. Under them, what
// the store could not say yet, without a key, while it is asked or when it failed (see
// AskingUploaded). Over the table, while nothing is pending, what goes there (see
// NothingToSubmit).
// builds: those of the history and the targets of the builder, oldest first, with store, the
// platform of the build that goes to a store, for those that make one. submits: the targets of the uploads, by platform, each with the key of
// the build it uploads. onSubmit(build): uploads one. onCancel(key): cancels an upload. onLogs(id):
// opens the panel of the session on a command. onAccount: opens the screen of the account, which has
// the credentials. platform, onPlatform: the tab of the platform chosen, which the screen keeps while
// another of its tabs is open. inert: no focus, keys nor clicks.
export function SubmitTable({
    dir,
    builds,
    submits,
    platform,
    onPlatform,
    onSubmit,
    onCancel,
    onLogs,
    onAccount,
    onBuild,
    inert = false,
}) {
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    const listRef = useRef(null)
    const { height: listHeight } = useBoxMetrics(listRef)
    const [selected, setSelected] = useState(null)
    // The key of the store of the platform kept by uno: a team key of App Store Connect, which uploads
    // the .ipa, or the key of a Google service account.
    const hasKey = useMemo(
        () => (platform === 'ios' ? savedApiKeys() : savedServiceAccountKeys()).length > 0,
        [inert, platform],
    )
    // The app of the project in the store: its bundle id, or its package name; none while it is the
    // provisional one, which no store has (see lib/app-id.js).
    const appId = useMemo(() => {
        const id = platform === 'ios' ? projectBundleId(dir) : projectPackageName(dir)
        return isProvisional(id) ? undefined : id
    }, [dir, platform, inert])
    // Asked again once an upload ends, which the store has then.
    const ended = submits.map((target) => target.ended ?? '').join(' ')
    const store = useUploaded(dir, platform, appId, hasKey, ended)
    const uploaded = platform === 'ios' ? store?.data?.builds : store?.data?.releases
    const versionCodes = platform === 'android' ? store?.data?.versionCodes : undefined
    // The same items while the store says the same, which the list knows the chosen one by.
    const uploadedItems = useMemo(
        () =>
            (uploaded ?? []).map((one, index) => ({
                ...one,
                key: one.id ?? `${one.track}:${one.versionCodes.join(',')}:${index}`,
            })),
        [uploaded],
    )
    const asks = Boolean(appId)

    // The store has not said yet what it has, the first time it is asked: once it answers, or fails,
    // what it said goes on while it is asked again.
    const checking = asks && hasKey && store?.data === undefined && !store?.error
    const context = {
        dir,
        submits,
        checking,
        uploaded: platform === 'ios' ? uploaded : undefined,
        versionCodes,
        hasKey,
        onSubmit,
        onCancel,
        onLogs,
        onAccount,
    }
    const pending = pendingBuilds(builds, platform, context)
    const items = [...pending, ...(asks ? uploadedItems : [])]
    const current = items.find((item) => item.key === selected) ?? items[0]
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
            <Tabs>
                {PLATFORMS.map((one) => (
                    <Tab
                        key={one.value}
                        label={one.label}
                        active={platform === one.value}
                        onSelect={() => onPlatform(one.value)}
                        inert={inert}
                    />
                ))}
            </Tabs>
            <Rule marginX={1} />
            <Box
                ref={ref}
                flexGrow={1}
                flexBasis={0}
                flexDirection="column"
                paddingX={2}
                paddingY={1}
                overflow="hidden"
            >
                {pending.length === 0 && (
                    <NothingToSubmit platform={platform} onBuild={onBuild} inert={inert} />
                )}
                <Box
                    ref={listRef}
                    flexGrow={1}
                    flexBasis={0}
                    flexDirection="column"
                    overflow="hidden"
                >
                    <JobList
                        id="submit"
                        items={items}
                        current={current}
                        columns={COLUMNS}
                        named
                        rowOf={(item) =>
                            pending.includes(item)
                                ? rowOf(item, context)
                                : platform === 'ios'
                                  ? uploadedRow(item)
                                  : releaseRow(item)
                        }
                        actions={ACTIONS}
                        actionsOf={(item) =>
                            pending.includes(item)
                                ? actionsOf(item, context)
                                : item.url
                                  ? { version: { onPress: () => openBrowser(item.url) } }
                                  : {}
                        }
                        width={Math.max(0, width - 4)}
                        fits={Math.max(1, Math.floor((listHeight - LIST_CHROME + 1) / ROWS))}
                        onSelect={setSelected}
                        inert={inert}
                    />
                    {asks && uploadedItems.length === 0 && (
                        <AskingUploaded
                            store={store}
                            hasKey={hasKey}
                            platform={platform}
                            onAccount={onAccount}
                            inert={inert}
                        />
                    )}
                </Box>
            </Box>
        </Box>
    )
}

// What the store of a platform has of the app of a project (see UPLOADED), by its id, the bundle id
// or the package name, asked with uno submit --action list, whose log is in the session, when the tab
// opens, at most once in UPLOADED_FOR, and again once an upload ends, since ended, the uploads that
// have ended, changed; never without a key of the store.
function useUploaded(dir, platform, appId, hasKey, ended) {
    const [, setAnswered] = useState(0)
    const id = `${platform}:${dir}`
    const known = UPLOADED.get(id)
    useEffect(() => {
        if (!appId || !hasKey || known?.loading) return
        if (known && known.ended === ended && Date.now() - known.at < UPLOADED_FOR) return
        UPLOADED.set(id, { ...known, loading: true, ended })
        setAnswered((count) => count + 1)
        const app = platform === 'ios' ? ['--bundle-id', appId] : ['--package', appId]
        runUno(['submit', '--platform', platform, '--action', 'list', ...app])
            .then(({ data }) => UPLOADED.set(id, { data, ended, at: Date.now() }))
            .catch((error) =>
                UPLOADED.set(id, {
                    data: UPLOADED.get(id)?.data,
                    error: error.event ?? { message: error.message },
                    ended,
                    at: Date.now(),
                }),
            )
            .finally(() => setAnswered((count) => count + 1))
    }, [id, appId, hasKey, ended, known?.loading])
    return known
}

// Under the table, before the store has said of a build: without a key, which asks it, while it is
// asked, or when it could not say. Nothing once it says it has none.
function AskingUploaded({ store, hasKey, platform, onAccount, inert }) {
    const [title, ...lines] = !hasKey
        ? [
              {
                  parts:
                      platform === 'ios'
                          ? [
                                'To list the builds you need an ',
                                {
                                    link: PLACES.appStoreConnectKey.label,
                                    onPress: () => onAccount(PLACES.appStoreConnectKey),
                                },
                                '.',
                            ]
                          : [
                                'To list the releases you need a ',
                                {
                                    link: PLACES.serviceAccountKey.label,
                                    onPress: () => onAccount(PLACES.serviceAccountKey),
                                },
                                '.',
                            ],
              },
          ]
        : store?.error
          ? [
                { text: store.error.message, color: theme.status.danger },
                ...(store.error.hint ? [{ text: store.error.hint }] : []),
            ]
          : store?.data
            ? []
            : [
                  {
                      text: `Asking ${platform === 'ios' ? 'App Store Connect' : 'Google Play'}…`,
                      color: theme.text.secondary,
                  },
              ]
    if (!title) return null
    return (
        <Box flexDirection="column" flexShrink={0} alignItems="center" paddingY={1} gap={1}>
            {title.parts ? (
                <Sentence
                    align="center"
                    inert={inert}
                    color={theme.text.secondary}
                    parts={title.parts}
                />
            ) : (
                <Selectable wrap="wrap" align="center" lines={[title]} />
            )}
            {lines.length > 0 && (
                <Selectable
                    wrap="wrap"
                    align="center"
                    lines={lines.map((line) => ({ text: line.text, color: theme.text.tertiary }))}
                />
            )}
        </Box>
    )
}

// Over the table while nothing is pending on the platform, even with the builds that App Store Connect
// has under it: that a build of its kind goes there.
function NothingToSubmit({ platform, onBuild, inert }) {
    return (
        <Box flexDirection="column" flexShrink={0} alignItems="center" marginBottom={1} gap={1}>
            <Selectable
                align="center"
                lines={[{ text: 'Nothing to submit yet', color: theme.text.secondary }]}
            />
            <Sentence
                align="center"
                inert={inert}
                parts={[
                    'Go to ',
                    { link: 'Build', onPress: onBuild },
                    platform === 'ios'
                        ? ', and create an App Store release.'
                        : ', and create an AAB release.',
                ]}
            />
        </Box>
    )
}
