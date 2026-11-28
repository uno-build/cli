import { statSync } from "node:fs"
import { useEffect, useMemo, useRef, useState } from "react"
import { Box, Text, useBoxMetrics } from "ink"
import { ipaInfo } from "../../commands/publish/ios/ipa.mjs"
import { savedApiKeys } from "../../lib/credentials.js"
import { projectAab } from "../../lib/android.js"
import { projectBundleId, projectIpa } from "../../lib/apple.js"
import { openBrowser } from "../../lib/browser.js"
import { formatBytes } from "../events.js"
import { canReveal, reveal } from "../reveal.js"
import { runUno } from "../runner.js"
import { theme } from "../theme.js"
import { builtFile, commandOf, shownPath } from "./BuildTable.jsx"
import { Spinner } from "./DeviceList.jsx"
import { JobList, LIST_CHROME, ROWS } from "./JobList.jsx"
import { Rule } from "./Rule.jsx"
import { Tab, Tabs } from "./Tab.jsx"

// The columns of what goes to a store, on its first row, each with its width, which takes 2 for the
// space between it and the next: the status on the left, and the rest on the right; the platform is
// the tab it is in. With less room, the table leaves out the version.
const COLUMNS = [
    { name: "status", title: "STATUS", width: 15 },
    { name: "store", title: "STORE", min: 12, max: 20 },
    { name: "version", title: "VERSION", width: 12 },
]
// The tabs of the platforms, in their order.
const PLATFORMS = [
    { value: "ios", label: "iOS" },
    { value: "android", label: "Android" },
]
const DROPS = ["version"]
// The actions of one, on the right of its second row, in the order of Tab, after the link of its
// file, which is on the left of it (see actionsOf).
const ACTIONS = ["reveal", "submit", "key", "cancel", "log"]
// The actions of a build that App Store Connect has: the link to its page there.
const UPLOADED_ACTIONS = ["open"]

// The builds that go to a store, by their platform: the .ipa for the App Store, to App Store
// Connect, and the signed .aab, to Google Play, each the one of its kind that uno build leaves in
// the project, which the next build of its kind replaces (see lib/apple.js and lib/android.js).
const STORES = {
    ios: { label: "iOS", store: "App Store", file: projectIpa },
    android: { label: "Android", store: "Google Play", file: projectAab },
}

// The step of uno upload that waits for Apple to process the build (see commands/upload/ios.mjs).
const PROCESSING = "Processing by Apple"

// What an .ipa says of itself (see ipaInfo), by its path and when it was written: undefined while it
// is read, and null when it cannot be, like where there is no plutil. Kept for the TUI, so that a
// build is read once.
const IPA_INFO = new Map()

// What App Store Connect has of the app of a project, by the folder of the project: { data, error,
// loading, ended, at }, data being the result of uno upload --action list, error the event of its
// error, ended the uploads that had ended when it asked, and at when it answered. Kept for the TUI,
// so that the tab shows what it knew while it asks again.
const UPLOADED = new Map()
// How long what Apple said holds when the tab opens again.
const UPLOADED_FOR = 60_000

// The builds that go to a store, as the project has them: one for each platform whose file is there,
// or that builds it now, with { key, platform, label, store, file, mtime, size }, mtime and size
// being null for one that is not there yet.
function storeBuilds(dir, builds) {
    return Object.entries(STORES).flatMap(([platform, { label, store, file: fileOf }]) => {
        const file = fileOf(dir)
        if (!file) return []
        let stat = null
        try {
            stat = statSync(file)
            if (!stat.isFile()) stat = null
        } catch {
            // Not built yet, or moved since.
        }
        const building = builds.some((build) => build.command && build.store === platform)
        if (!stat && !building) return []
        return [
            {
                key: platform,
                platform,
                label,
                store,
                file,
                mtime: stat?.mtimeMs ?? null,
                size: stat ? formatBytes(stat.size) : null,
            },
        ]
    })
}

// The version of a build that goes to a store, as "1.0.0 (3)": of the .ipa, which says it, or else
// of the build of the session that made the file, when it is the one there; undefined while the .ipa
// is read, and null when it is not known.
function versionOf(item, builds) {
    if (item.mtime === null) return null
    if (item.platform === "ios") {
        const info = IPA_INFO.get(`${item.file}:${item.mtime}`)
        if (info === undefined) return undefined
        if (info) return `${info.version} (${info.buildNumber})`
    }
    const made = builds.findLast(
        (build) => build.status === "exited" && builtFile(build) === item.file && build.ended >= item.mtime,
    )
    const data = made && commandOf(made, "build").result
    return data?.version ? `${data.version} (${data.buildNumber})` : null
}

// Whether App Store Connect has the build of an .ipa already, by its version and its build number,
// which it takes once: then there is no Submit, which would fail.
function inStore(item, uploaded) {
    const info = item.platform === "ios" && IPA_INFO.get(`${item.file}:${item.mtime}`)
    return Boolean(
        info &&
            uploaded?.some((build) => build.version === info.version && build.buildNumber === info.buildNumber),
    )
}

// What a build that goes to a store is doing: building again, being uploaded, processed or
// cancelled, uploaded, by this session or before, as App Store Connect says, failed, or ready to
// submit. upload is the last one of its platform, the one
// of this file, or one that still runs; building, the build that replaces it.
function stateOf(item, { builds, submits, uploaded }) {
    const last = submits.find((target) => target.key === item.platform)
    const upload =
        last && (last.command || (last.file === item.file && last.mtime === item.mtime)) ? last : undefined
    const building = builds.find((build) => build.command && build.store === item.platform)
    if (upload?.command) {
        if (upload.status === "stopping") return { name: "cancelling", upload }
        return { name: upload.command.step === PROCESSING ? "processing" : "uploading", upload }
    }
    if (building) return { name: "building", upload, building }
    if (!upload) return { name: inStore(item, uploaded) ? "uploaded" : "ready" }
    if (upload.status === "exited") return { name: commandOf(upload, "upload")?.result?.state ? "processed" : "uploaded", upload }
    return { name: upload.status === "failed" ? "failed" : "cancelled", upload }
}

// What a row shows of a build that goes to a store: its mark, its status and its colour, its
// platform, its store and its version, and its second row, which is its file,
// with its size, the step of what it is doing, or why the upload failed.
function rowOf(item, context) {
    const { dir, builds } = context
    const state = stateOf(item, context)
    const command = state.upload?.commands?.at(-1)
    const file = item.mtime !== null ? { file: item.file, path: shownPath(dir, item.file), size: item.size } : null
    const spinning = (status, step) => ({
        mark: <Spinner color={theme.highlight} />,
        status,
        color: theme.highlight,
        second: { text: step ?? "", color: theme.text.secondary },
    })
    const shown = (() => {
        switch (state.name) {
            case "building":
                return spinning("Building…", state.building.command.step)
            case "uploading":
                return spinning("Uploading…", command?.step)
            case "processing":
                return spinning("Processing…", "Apple is processing it, which takes up to half an hour")
            case "cancelling":
                return spinning("Cancelling…", command?.step)
            case "processed":
            case "uploaded":
                return {
                    mark: <Text color={theme.status.success}>✔</Text>,
                    status: state.name === "processed" ? "In TestFlight" : "Uploaded",
                    color: theme.text.secondary,
                    second: file,
                }
            case "failed":
                return {
                    mark: <Text color={theme.status.danger}>✖</Text>,
                    status: "Failed",
                    color: theme.status.danger,
                    second: { text: command?.error?.message ?? command?.failure ?? "", color: theme.status.danger },
                }
            case "cancelled":
                return {
                    mark: <Text color={theme.text.disabled}>•</Text>,
                    status: "Cancelled",
                    color: theme.text.tertiary,
                    second: file,
                }
            default:
                // Only iOS uploads for now: Android shows its .aab, which Google Play will take.
                return item.platform === "ios"
                    ? { mark: <Text color={theme.brand.text}>•</Text>, status: "Ready", color: theme.text.primary, second: file }
                    : { mark: <Text color={theme.text.disabled}>•</Text>, status: "Built", color: theme.text.secondary, second: file }
        }
    })()
    const version = versionOf(item, builds)
    return {
        mark: shown.mark,
        cells: {
            status: shown.status,
            store: item.store,
            version: version === undefined ? "…" : (version ?? "—"),
        },
        colors: {
            status: shown.color,
            store: theme.text.primary,
            version: theme.text.secondary,
        },
        bold: ["store"],
        second: shown.second ?? { text: "" },
        note:
            item.platform === "android" && state.name === "ready"
                ? { text: "Google Play is coming soon", color: theme.text.disabled }
                : undefined,
    }
}

// The actions of a build that goes to a store: Submit, a tinted button like + Build, which uploads an .ipa to App Store Connect
// with a team key that uno keeps, ready, or again after it failed or was cancelled; Import a team
// key instead, which opens the credentials of the account, when uno keeps none; Cancel while it
// uploads, and Log, which opens the last command of the upload in the panel of the session. reveal:
// the link of its file (see PathLink), while no build replaces it.
function actionsOf(item, context) {
    const { hasKey, onSubmit, onCancel, onLogs, onAccount } = context
    const state = stateOf(item, context)
    const last = state.upload?.commands?.at(-1)
    const log = last && { label: "Log", onPress: () => onLogs(last.id) }
    const reveal_file =
        item.mtime !== null && state.name !== "building" && canReveal() && { onPress: () => reveal(item.file) }
    if (["uploading", "processing", "cancelling"].includes(state.name))
        return {
            cancel: { label: "Cancel", disabled: state.name === "cancelling", onPress: () => onCancel(item.platform) },
            log,
        }
    const submits = item.platform === "ios" && ["ready", "failed", "cancelled"].includes(state.name)
    return {
        reveal: reveal_file,
        submit: submits && hasKey && { label: "Submit", variant: "tinted", onPress: () => onSubmit(item) },
        key: submits && !hasKey && { label: "Import a team key", onPress: onAccount },
        log,
    }
}

// A date of Apple as the table shows it: Nov 27, 10:00, with the year when it is not this one.
function dateText(iso, { time = true } = {}) {
    const date = new Date(iso)
    const year = date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }
    const day = date.toLocaleDateString("en", { month: "short", day: "numeric", ...year })
    const pad = (value) => String(value).padStart(2, "0")
    return time ? `${day}, ${pad(date.getHours())}:${pad(date.getMinutes())}` : day
}

// Where a build that App Store Connect has is, as the status of its row, its mark and its colour,
// and what its second row adds: processed by Apple, or not taken; for the App Store, in review,
// approved, released or rejected; else expired, waiting for the export compliance, or in TestFlight.
const IN_REVIEW = ["WAITING_FOR_REVIEW", "IN_REVIEW", "READY_FOR_REVIEW", "WAITING_FOR_EXPORT_COMPLIANCE"]
const APPROVED = ["ACCEPTED", "PENDING_APPLE_RELEASE", "PENDING_DEVELOPER_RELEASE", "PROCESSING_FOR_DISTRIBUTION"]
const RELEASED = ["READY_FOR_DISTRIBUTION", "READY_FOR_SALE"]
const REJECTED = ["REJECTED", "METADATA_REJECTED", "INVALID_BINARY"]
function uploadedState(build) {
    const dot = (color) => <Text color={color}>•</Text>
    const done = <Text color={theme.status.success}>✔</Text>
    const store = build.appStore?.state
    if (build.processing === "PROCESSING")
        return { mark: dot(theme.highlight), status: "Processing", color: theme.highlight, note: "Apple is processing it" }
    if (build.processing === "FAILED" || build.processing === "INVALID")
        return {
            mark: <Text color={theme.status.danger}>✖</Text>,
            status: "Invalid",
            color: theme.status.danger,
            note: "Apple did not take it: App Store Connect says why",
        }
    if (RELEASED.includes(store)) return { mark: done, status: "Released", color: theme.text.secondary, note: `On the App Store, ${build.appStore.version}` }
    if (APPROVED.includes(store)) return { mark: done, status: "Approved", color: theme.text.secondary, note: "Approved for the App Store" }
    if (IN_REVIEW.includes(store)) return { mark: dot(theme.highlight), status: "In review", color: theme.highlight, note: "In review for the App Store" }
    if (REJECTED.includes(store))
        return { mark: <Text color={theme.status.danger}>✖</Text>, status: "Rejected", color: theme.status.danger, note: "Rejected for the App Store" }
    if (build.expired) return { mark: dot(theme.text.disabled), status: "Expired", color: theme.text.tertiary }
    if (build.testflight?.internal === "MISSING_EXPORT_COMPLIANCE")
        return {
            mark: dot(theme.highlight),
            status: "Action needed",
            color: theme.highlight,
            note: "TestFlight waits for its export compliance",
        }
    return { mark: done, status: "In TestFlight", color: theme.text.secondary }
}

// What a row shows of a build that App Store Connect has, like those of the project: its status,
// its version, and on its second row when it was uploaded, until when TestFlight has it, and where it is.
function uploadedRow(build) {
    const state = uploadedState(build)
    const dates = [
        build.uploaded && `Uploaded ${dateText(build.uploaded)}`,
        build.expires && !build.expired && `expires ${dateText(build.expires, { time: false })}`,
    ]
    return {
        mark: state.mark,
        cells: {
            status: state.status,
            store: "App Store",
            version: build.version ? `${build.version} (${build.buildNumber})` : build.buildNumber,
        },
        colors: {
            status: state.color,
            store: theme.text.primary,
            version: theme.text.secondary,
        },
        bold: ["store"],
        second: { text: [...dates, state.note].filter(Boolean).join(" · "), color: theme.text.tertiary },
    }
}

// The builds of the project that go to a store, under a row of tabs of their own with a line under
// it, one for each platform, iOS and Android, like the credentials of Account: in a table (see
// JobList), STATUS, STORE and VERSION, the one of the platform. They are the files of the project, not
// the builds of the session, so that a build of another day, or of uno build in a terminal, is
// there too: on iOS, the .ipa for the App Store, which Submit uploads to App Store Connect, for
// TestFlight, with uno upload, and on Android the signed .aab, which Google Play will take. Each
// build replaces the one of its kind, so there is one, which shows Building… while a build replaces
// it. Its first row has its mark and its status on the left, and on the right its store and its version, which an .ipa says; the second, its file, relative to
// the project, as a link that shows it (see PathLink), with its size, or what its upload is doing,
// or why it failed, in red, and on its right its actions (see actionsOf). An upload is of the file
// it took: once a build replaces it, the new one is Ready. With none yet, it says what goes there.
// Under it, on iOS, a table of the same columns has the builds that App Store Connect
// has of the app, the newest first, with where each one is and a link to it there, which uno upload
// --action list gives with a team key (see useUploaded); an .ipa among them is Uploaded, without
// Submit, since a build number goes once.
// builds: the targets of the builder, with store, the platform of the build that goes to a store,
// for those that make one. submits: the targets of the uploads, by platform, each with the file it
// took and when it was written. onSubmit(item): uploads one. onCancel(key): cancels an upload.
// onLogs(id): opens the panel of the session on a command. onAccount: opens the screen of the
// account, which has the credentials. platform, onPlatform: the tab of the platform chosen, which
// the screen keeps while another of its tabs is open. inert: no focus, keys nor clicks.
export function SubmitTable({
    dir,
    builds,
    submits,
    platform,
    onPlatform,
    selected,
    onSelect,
    onSubmit,
    onCancel,
    onLogs,
    onAccount,
    inert = false,
}) {
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    const uploadedRef = useRef(null)
    const { height: uploadedHeight } = useBoxMetrics(uploadedRef)
    const [, setRead] = useState(0)
    const [selectedUpload, setSelectedUpload] = useState(null)
    // The files are looked for again when a build or an upload changes how it goes, and when the
    // screen takes the keys again, like back from a dialog or from the account.
    const changes = [...builds, ...submits].map((target) => `${target.key}:${target.status}`).join(" ")
    const items = useMemo(
        () => storeBuilds(dir, builds).sort((a, b) => (b.mtime ?? Infinity) - (a.mtime ?? Infinity)),
        [dir, changes, inert],
    )
    // A team key of App Store Connect, which uploads the .ipa, kept by uno.
    const hasKey = useMemo(() => savedApiKeys().length > 0, [inert])
    const current = items.find((item) => item.key === selected) ?? items[0]
    const bundleId = useMemo(() => projectBundleId(dir), [dir])
    // Asked again once an upload ends, which App Store Connect has then.
    const ended = submits.map((target) => target.ended ?? "").join(" ")
    const store = useUploaded(dir, bundleId, hasKey, ended)
    const uploaded = store?.data?.builds
    // The same items while Apple says the same, which the list knows the chosen one by.
    const uploadedItems = useMemo(() => (uploaded ?? []).map((build) => ({ ...build, key: build.id })), [uploaded])
    const currentUpload = uploadedItems.find((build) => build.key === selectedUpload) ?? uploadedItems[0]

    // An .ipa says its version, which takes unzip and plutil, out of the way of the screen.
    useEffect(() => {
        for (const item of items) {
            const key = `${item.file}:${item.mtime}`
            if (item.platform !== "ios" || item.mtime === null || IPA_INFO.has(key)) continue
            IPA_INFO.set(key, undefined)
            ipaInfo(item.file)
                .catch(() => null)
                .then((info) => {
                    IPA_INFO.set(key, info)
                    setRead((count) => count + 1)
                })
        }
    }, [items])

    // An .ipa that is not for the App Store, like one of an older uno, which named every
    // distribution so, is not there.
    const shown = items.filter((item) => {
        const info = item.platform === "ios" && IPA_INFO.get(`${item.file}:${item.mtime}`)
        return item.platform === platform && (!info?.distribution || info.distribution === "app-store")
    })
    const context = { dir, builds, submits, uploaded, hasKey, onSubmit, onCancel, onLogs, onAccount }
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
            <Box ref={ref} flexGrow={1} flexBasis={0} flexDirection="column" paddingX={2} paddingY={1} overflow="hidden">
                {/* As tall as its build, one at most: the rest is for what is uploaded. */}
                <Box flexShrink={0} flexDirection="column">
                    <JobList
                        id="submit"
                        items={shown}
                        current={shown.includes(current) ? current : shown[0]}
                        columns={COLUMNS}
                        drops={DROPS}
                        rowOf={(item) => rowOf(item, context)}
                        actions={ACTIONS}
                        actionsOf={(item) => actionsOf(item, context)}
                        empty={<NothingToSubmit platform={platform} />}
                        width={Math.max(0, width - 4)}
                        fits={Math.max(1, shown.length)}
                        onSelect={onSelect}
                        inert={inert}
                    />
                </Box>
                {platform === "ios" && bundleId && (
                    <>
                        <UploadedTitle store={store} hasKey={hasKey} />
                        <Box ref={uploadedRef} flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
                            <JobList
                                id="uploaded"
                                items={uploadedItems}
                                current={currentUpload}
                                columns={COLUMNS}
                                drops={DROPS}
                                rowOf={uploadedRow}
                                actions={UPLOADED_ACTIONS}
                                actionsOf={(build) => ({
                                    open: { label: "App Store Connect", onPress: () => openBrowser(build.url) },
                                })}
                                empty={<NothingUploaded store={store} hasKey={hasKey} />}
                                width={Math.max(0, width - 4)}
                                fits={Math.max(1, Math.floor((uploadedHeight - LIST_CHROME + 1) / ROWS))}
                                onSelect={setSelectedUpload}
                                inert={inert}
                            />
                        </Box>
                    </>
                )}
            </Box>
        </Box>
    )
}

// What App Store Connect has of the app of a project (see UPLOADED), asked with uno upload --action
// list, whose log is in the session, when the tab opens, at most once in UPLOADED_FOR, and again
// once an upload ends, since ended, the uploads that have ended, changed; never without a team key.
function useUploaded(dir, bundleId, hasKey, ended) {
    const [, setAnswered] = useState(0)
    const known = UPLOADED.get(dir)
    useEffect(() => {
        if (!bundleId || !hasKey || known?.loading) return
        if (known && known.ended === ended && Date.now() - known.at < UPLOADED_FOR) return
        UPLOADED.set(dir, { ...known, loading: true, ended })
        setAnswered((count) => count + 1)
        runUno(["upload", "--platform", "ios", "--action", "list", "--bundle-id", bundleId])
            .then(({ data }) => UPLOADED.set(dir, { data, ended, at: Date.now() }))
            .catch((error) =>
                UPLOADED.set(dir, {
                    data: UPLOADED.get(dir)?.data,
                    error: error.event ?? { message: error.message },
                    ended,
                    at: Date.now(),
                }),
            )
            .finally(() => setAnswered((count) => count + 1))
    }, [dir, bundleId, hasKey, ended, known?.loading])
    return known
}

// The title of the builds that App Store Connect has, with what it says on its right: that it is
// asked, how many there are, of which app, or why it could not say.
function UploadedTitle({ store, hasKey }) {
    const count = store?.data?.builds.length
    const note = !hasKey
        ? null
        : store?.loading
          ? { text: "Asking App Store Connect…", color: theme.highlight }
          : store?.error && store?.data
            ? { text: store.error.message, color: theme.status.danger }
            : store?.data
              ? { text: `${count} ${count === 1 ? "build" : "builds"} of ${store.data.app.name}`, color: theme.text.tertiary }
              : null
    return (
        <Box flexShrink={0} marginTop={1} paddingX={1} justifyContent="space-between" gap={2}>
            <Text color={theme.text.secondary} bold>
                In App Store Connect
            </Text>
            {note && (
                <Text color={note.color} wrap="truncate-end">
                    {note.text}
                </Text>
            )}
        </Box>
    )
}

// The table of what App Store Connect has, between its lines, before it has a build: without a
// team key, which asks it, while it is asked, when it could not say, or when it has none.
function NothingUploaded({ store, hasKey }) {
    const [title, ...lines] = !hasKey
        ? [
              { text: "A team key of App Store Connect lists its builds", color: theme.text.secondary },
              { text: "Import one in ☰ uno, Credentials" },
          ]
        : store?.error
          ? [{ text: store.error.message, color: theme.status.danger }, ...(store.error.hint ? [{ text: store.error.hint }] : [])]
          : store?.data
            ? [{ text: "Nothing uploaded yet", color: theme.text.secondary }, { text: "Submit uploads the .ipa of the App Store" }]
            : [{ text: "Asking App Store Connect…", color: theme.text.secondary }]
    return (
        <Box flexDirection="column" flexShrink={0} alignItems="center" paddingY={1} gap={1}>
            <Text color={title.color} wrap="wrap">
                {title.text}
            </Text>
            {lines.length > 0 && (
                <Box flexDirection="column" alignItems="center">
                    {lines.map((line) => (
                        <Text key={line.text} color={theme.text.tertiary} wrap="wrap">
                            {line.text}
                        </Text>
                    ))}
                </Box>
            )}
        </Box>
    )
}

// The table before there is anything to submit on the platform, between its lines.
function NothingToSubmit({ platform }) {
    return (
        <Box flexDirection="column" flexShrink={0} alignItems="center" paddingY={1} gap={1}>
            <Text color={theme.text.secondary}>Nothing to submit yet</Text>
            <Text color={theme.text.tertiary}>
                {platform === "ios" ? "A build for the App Store shows here" : "A build as an AAB shows here"}
            </Text>
        </Box>
    )
}
