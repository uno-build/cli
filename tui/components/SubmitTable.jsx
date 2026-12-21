import { useEffect, useMemo, useRef, useState } from 'react'
import { Box, Text, useBoxMetrics } from 'ink'
import {
    UPLOADED_FOR,
    listArgs,
    pendingActions,
    pendingBuilds,
    pendingRow,
    releaseRow,
    storeInfo,
    uploadedRow,
} from '../submit.js'
import { openBrowser } from '../../lib/browser.js'
import { runUno } from '../runner.js'
import { PLACES } from '../places.js'
import { theme } from '../theme.js'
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

// What the store of a platform has of the app of a project, App Store Connect or Google Play, by the
// platform and the folder of the project: { data, error, loading, ended, at }, data being the result
// of uno submit --action list, error the event of its error, ended the last upload of this platform
// when it asked, and at when it answered. Kept for the TUI, so that the tab shows what it knew while it asks
// again.
const UPLOADED = new Map()
// The shared rows describe their marks without depending on React.
function inkRow(row) {
    const { symbol, color } = row.mark
    return {
        ...row,
        mark: symbol ? <Text color={color}>{symbol}</Text> : <Spinner color={color} />,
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
    const { appId, hasKey } = useMemo(() => storeInfo(dir, platform), [dir, platform, inert])
    // Asked again once an upload ends, which the store has then.
    const upload = submits.find((target) => target.key === platform)
    const store = useUploaded(dir, platform, appId, hasKey && !upload?.command, upload?.ended)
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
                            inkRow(
                                pending.includes(item)
                                    ? pendingRow(item, context)
                                    : platform === 'ios'
                                      ? uploadedRow(item)
                                      : releaseRow(item),
                            )
                        }
                        actions={ACTIONS}
                        actionsOf={(item) =>
                            pending.includes(item)
                                ? pendingActions(item, context)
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
// opens, at most once in UPLOADED_FOR, and again once an upload to this store ends.
function useUploaded(dir, platform, appId, hasKey, ended) {
    const [, setAnswered] = useState(0)
    const id = `${platform}:${dir}:${appId}`
    const known = UPLOADED.get(id)
    useEffect(() => {
        if (!appId || !hasKey || known?.loading) return
        if (known && known.ended === ended && Date.now() - known.at < UPLOADED_FOR) return
        UPLOADED.set(id, { ...known, loading: true, ended })
        setAnswered((count) => count + 1)
        runUno(listArgs(platform, appId))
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
            {lines.map((line, i) => (
                <Sentence key={i} align="center" inert={inert} parts={[line.text]} />
            ))}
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
