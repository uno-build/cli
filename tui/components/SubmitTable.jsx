import { existsSync } from "node:fs"
import { useEffect, useMemo, useRef, useState } from "react"
import { Box, Text, useBoxMetrics } from "ink"
import { savedApiKeys } from "../../lib/credentials.js"
import { projectBundleId } from "../../lib/apple.js"
import { openBrowser } from "../../lib/browser.js"
import { canReveal, reveal } from "../reveal.js"
import { runUno } from "../runner.js"
import { theme } from "../theme.js"
import { builtFile, commandOf, shownPath, sizeOf } from "./BuildTable.jsx"
import { Spinner } from "./DeviceList.jsx"
import { JobList, LIST_CHROME } from "./JobList.jsx"
import { Rule } from "./Rule.jsx"
import { Tab, Tabs } from "./Tab.jsx"

// The columns of what goes to a store, on its first row, each with its width, which takes 2 for the
// space between it and the next: the status on the left, and on the right the version and the
// build number, which the store takes once for each version, aligned to its right, like the
// actions under it, as the time of a build is (see BuildTable). The platform is the tab it is in,
// which says the store too. The title of the status says which table it is: the build of the
// session, pending, and the builds that App Store Connect has, under it, which also have when each
// was uploaded and until when TestFlight has it, before the version, so that the version and the
// build number of both tables are in line. With less room, those leave, the expiry first.
const NUMBERS = [
    { name: "version", title: "VERSION", width: 14 },
    { name: "build", title: "BUILD", width: 9, right: true },
]
const PENDING_COLUMNS = [{ name: "status", title: "PENDING", width: 15 }, ...NUMBERS]
const UPLOADED_COLUMNS = [
    { name: "status", title: "IN APP STORE CONNECT", width: 22 },
    { name: "uploaded", title: "UPLOADED", width: 15 },
    { name: "expires", title: "EXPIRES", width: 14 },
    ...NUMBERS,
]
const UPLOADED_DROPS = ["expires", "uploaded"]
// The tabs of the platforms, in their order.
const PLATFORMS = [
    { value: "ios", label: "iOS" },
    { value: "android", label: "Android" },
]
// The actions of one, on the right of its second row, in the order of Tab, after the link of its
// file, which is on the left of it (see actionsOf).
const ACTIONS = ["reveal", "submit", "key", "cancel", "log"]
// The actions of a build that App Store Connect has: its version, a link to its page there.
const UPLOADED_ACTIONS = ["version"]

// The step of uno upload that waits for Apple to process the build (see commands/upload/ios.mjs).
const PROCESSING = "Processing by Apple"

// What App Store Connect has of the app of a project, by the folder of the project: { data, error,
// loading, ended, at }, data being the result of uno upload --action list, error the event of its
// error, ended the uploads that had ended when it asked, and at when it answered. Kept for the TUI,
// so that the tab shows what it knew while it asks again.
const UPLOADED = new Map()
// How long what Apple said holds when the tab opens again.
const UPLOADED_FOR = 60_000

// What the build of the session that goes to the store of a platform is doing: building, being
// uploaded, processed or cancelled, uploaded, blocked, as App Store Connect would not take it (see
// blockedBy), failed or cancelled, or ready to submit. upload is the
// last upload of the platform when it is of this build.
function stateOf(build, { submits, uploaded }) {
    if (build.command) return { name: "building" }
    const last = submits.find((target) => target.key === build.store)
    const upload = last?.build === build.key ? last : undefined
    if (upload?.command) {
        if (upload.status === "stopping") return { name: "cancelling", upload }
        return { name: upload.command.step === PROCESSING ? "processing" : "uploading", upload }
    }
    if (upload?.status === "exited") return { name: "uploaded", upload }
    const blocked = blockedBy(build, uploaded)
    if (blocked) return { name: "blocked", upload, reason: blocked }
    if (!upload) return { name: "ready" }
    return { name: upload.status === "failed" ? "failed" : "cancelled", upload }
}

// Whether a version, like 1.10.0, is greater than or the same as another, like 1.9.2, number by number.
function atLeast(version, other) {
    const a = version.split(".").map(Number)
    const b = other.split(".").map(Number)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
    }
    return true
}

// Why App Store Connect would not take an iOS build of the session, as what to do instead, from the
// builds it has (see useUploaded): a version of the App Store approved or released that is the same
// as its own or greater, which closes its version for new builds, or its build number for its
// version, which it takes once. Undefined when it would, or before Apple has said.
function blockedBy(build, uploaded) {
    const data = commandOf(build, "build")?.result
    if (build.store !== "ios" || !uploaded || !data?.version) return undefined
    const closed = uploaded.find(
        (one) =>
            one.appStore &&
            [...APPROVED, ...RELEASED].includes(one.appStore.state) &&
            atLeast(one.appStore.version, data.version),
    )
    // Short, next to the file: the columns say the version and the build number.
    if (closed) {
        const word = RELEASED.includes(closed.appStore.state) ? "released" : "approved"
        const what = closed.appStore.version === data.version ? word[0].toUpperCase() + word.slice(1) : `${closed.appStore.version} is ${word}`
        return `${what}: raise version in uno.config.json`
    }
    if (uploaded.some((one) => one.version === data.version && one.buildNumber === data.buildNumber))
        return "Uploaded: raise buildNumber in uno.config.json"
    return undefined
}

// The build of the session that is pending on a platform: the last one that goes to its store,
// while it builds or once built, as long as its file is there, and until it is uploaded, which App
// Store Connect has then (see SubmitTable). Each build of its kind replaces the file of the one
// before it, which cannot be uploaded then, so there is one at most. A build that failed or was
// cancelled is not one, but it may have taken the file of the one before it.
function pendingBuild(builds, platform, context) {
    const build = builds.findLast(
        (one) => one.store === platform && (one.command || one.status === "exited"),
    )
    if (!build) return undefined
    if (!build.command && !existsSync(builtFile(build) ?? "")) return undefined
    return stateOf(build, context).name === "uploaded" ? undefined : build
}

// What the row of a pending build shows: its mark, its status and its colour, its version and its
// build number, and its
// second row, which is its file, with its size, the step of what it is doing, or why the upload
// failed.
function rowOf(build, context) {
    const { dir } = context
    const state = stateOf(build, context)
    const command = state.upload?.commands?.at(-1)
    const data = commandOf(build, "build")?.result
    const file = builtFile(build)
    const shownFile = file ? { file, path: shownPath(dir, file), size: sizeOf(data, file) } : { text: "" }
    const spinning = (status, step) => ({
        mark: <Spinner color={theme.highlight} />,
        status,
        color: theme.highlight,
        second: { text: step ?? "", color: theme.text.secondary },
    })
    const shown = (() => {
        switch (state.name) {
            case "building":
                return spinning("Building…", build.command.step)
            case "uploading":
                return spinning("Uploading…", command?.step)
            case "processing":
                return spinning("Processing…", "Apple is processing it, which takes up to half an hour")
            case "cancelling":
                return spinning("Cancelling…", command?.step)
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
                    second: shownFile,
                }
            case "blocked":
                return {
                    mark: <Text color={theme.highlight}>•</Text>,
                    status: "Can't submit",
                    color: theme.highlight,
                    second: shownFile,
                }
            default:
                // Only iOS uploads for now: Android shows its .aab, which Google Play will take.
                return build.store === "ios"
                    ? { mark: <Text color={theme.brand.text}>•</Text>, status: "Ready", color: theme.text.primary, second: shownFile }
                    : { mark: <Text color={theme.text.disabled}>•</Text>, status: "Built", color: theme.text.secondary, second: shownFile }
        }
    })()
    return {
        mark: shown.mark,
        cells: {
            status: shown.status,
            version: data?.version ?? "—",
            build: data?.buildNumber ?? "—",
        },
        colors: { status: shown.color, version: theme.text.secondary, build: theme.text.secondary },
        second: shown.second,
        note:
            state.name === "blocked"
                ? { text: state.reason, color: theme.highlight }
                : build.store === "android" && state.name === "ready"
                  ? { text: "Google Play is coming soon", color: theme.text.disabled }
                  : undefined,
    }
}

// The actions of a pending build: Submit, a tinted button like + Build, which uploads an .ipa to App
// Store Connect with a team key that uno keeps, ready, or again after it failed or was cancelled,
// but not when App Store Connect would not take it, which its row says instead (see rowOf);
// Import a team key instead, which opens the credentials of the account, when uno keeps none; Cancel
// while it uploads; and Log, which opens the last command of the build while it builds, and then that
// of its upload, in the panel of the session. reveal: the link of its file (see PathLink), once built.
function actionsOf(build, context) {
    const { hasKey, onSubmit, onCancel, onLogs, onAccount } = context
    const state = stateOf(build, context)
    const last = (state.name === "building" ? build : state.upload)?.commands?.at(-1)
    const log = last && { label: "Log", onPress: () => onLogs(last.id) }
    if (state.name === "building") return { log }
    if (["uploading", "processing", "cancelling"].includes(state.name))
        return {
            cancel: { label: "Cancel", disabled: state.name === "cancelling", onPress: () => onCancel(build.store) },
            log,
        }
    const file = builtFile(build)
    const submits = build.store === "ios" && state.name !== "blocked"
    return {
        reveal: file && canReveal() && { onPress: () => reveal(file) },
        submit: submits && hasKey && { label: "Submit", variant: "tinted", onPress: () => onSubmit(build) },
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

// Where a build that App Store Connect has is, as the status of its row, its mark and its colour:
// processed by Apple, or not taken; for the App Store, in review, approved, released or rejected;
// else expired, waiting for its export compliance, or in TestFlight. App Store Connect says the rest,
// which the version links to.
const IN_REVIEW = ["WAITING_FOR_REVIEW", "IN_REVIEW", "READY_FOR_REVIEW", "WAITING_FOR_EXPORT_COMPLIANCE"]
const APPROVED = ["ACCEPTED", "PENDING_APPLE_RELEASE", "PENDING_DEVELOPER_RELEASE", "PROCESSING_FOR_DISTRIBUTION"]
const RELEASED = ["READY_FOR_DISTRIBUTION", "READY_FOR_SALE"]
const REJECTED = ["REJECTED", "METADATA_REJECTED", "INVALID_BINARY"]
function uploadedState(build) {
    const dot = (color) => <Text color={color}>•</Text>
    const done = <Text color={theme.status.success}>✔</Text>
    const store = build.appStore?.state
    const failed = <Text color={theme.status.danger}>✖</Text>
    if (build.processing === "PROCESSING") return { mark: dot(theme.highlight), status: "Processing", color: theme.highlight }
    if (build.processing === "FAILED" || build.processing === "INVALID")
        return { mark: failed, status: "Invalid", color: theme.status.danger }
    if (RELEASED.includes(store)) return { mark: done, status: "Released", color: theme.text.secondary }
    if (APPROVED.includes(store)) return { mark: done, status: "Approved", color: theme.text.secondary }
    if (IN_REVIEW.includes(store)) return { mark: dot(theme.highlight), status: "In review", color: theme.highlight }
    if (REJECTED.includes(store)) return { mark: failed, status: "Rejected", color: theme.status.danger }
    if (build.expired) return { mark: dot(theme.text.disabled), status: "Expired", color: theme.text.tertiary }
    if (build.testflight?.internal === "MISSING_EXPORT_COMPLIANCE")
        return { mark: dot(theme.highlight), status: "No compliance", color: theme.highlight }
    return { mark: done, status: "In TestFlight", color: theme.text.secondary }
}

// What the row of a build that App Store Connect has shows, its only one: its status, when it was
// uploaded, until when TestFlight has it, empty once it expired, which its status says, its version,
// which is a link to it there (see UPLOADED_ACTIONS), and its build number.
function uploadedRow(build) {
    const state = uploadedState(build)
    return {
        mark: state.mark,
        cells: {
            status: state.status,
            uploaded: build.uploaded ? dateText(build.uploaded) : "—",
            expires: build.expires && !build.expired ? dateText(build.expires, { time: false }) : "",
            version: build.version ?? "—",
            build: build.buildNumber,
        },
        colors: {
            status: state.color,
            uploaded: theme.text.secondary,
            expires: theme.text.secondary,
            build: theme.text.secondary,
        },
    }
}

// What goes to a store, under a row of tabs of its own with a line under it, one for each platform,
// iOS and Android, like the credentials of Account, in tables (see JobList) of the status, VERSION and BUILD.
// Pending has the build of the session that goes to the store of the platform (see pendingBuild):
// on iOS, one for the App Store, which Submit uploads to App Store Connect, for TestFlight, with uno
// upload, and on Android an AAB, which Google Play will take. Its first row has its mark and its
// status on the left, and its version and build number on the right; the second, its file, relative to the project,
// as a link that shows it (see PathLink), with its size, or what it is doing, or why its upload
// failed, in red, and on its right its actions (see actionsOf). Once uploaded, it is no longer
// pending, and In App Store Connect has it. With none, it says what goes there.
// Under it, on iOS, In App Store Connect has the builds that App Store Connect has of the app, the
// newest first, a row each, with where each one is, when it was uploaded and until when TestFlight
// has it, and its version, a link to it there, which uno upload --action list gives with a team key
// (see useUploaded).
// builds: the targets of the builder, with store, the platform of the build that goes to a store,
// for those that make one. submits: the targets of the uploads, by platform, each with the key of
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
    inert = false,
}) {
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    const uploadedRef = useRef(null)
    const { height: uploadedHeight } = useBoxMetrics(uploadedRef)
    const [selectedUpload, setSelectedUpload] = useState(null)
    // A team key of App Store Connect, which uploads the .ipa, kept by uno.
    const hasKey = useMemo(() => savedApiKeys().length > 0, [inert])
    const bundleId = useMemo(() => projectBundleId(dir), [dir])
    // Asked again once an upload ends, which App Store Connect has then.
    const ended = submits.map((target) => target.ended ?? "").join(" ")
    const store = useUploaded(dir, bundleId, hasKey, ended)
    const uploaded = store?.data?.builds
    // The same items while Apple says the same, which the list knows the chosen one by.
    const uploadedItems = useMemo(() => (uploaded ?? []).map((build) => ({ ...build, key: build.id })), [uploaded])
    const currentUpload = uploadedItems.find((build) => build.key === selectedUpload) ?? uploadedItems[0]

    const context = { dir, submits, uploaded, hasKey, onSubmit, onCancel, onLogs, onAccount }
    const pending = pendingBuild(builds, platform, context)
    const shown = pending ? [pending] : []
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
                        current={shown[0]}
                        columns={PENDING_COLUMNS}
                        rowOf={(item) => rowOf(item, context)}
                        actions={ACTIONS}
                        actionsOf={(item) => actionsOf(item, context)}
                        empty={<NothingToSubmit platform={platform} />}
                        width={Math.max(0, width - 4)}
                        fits={1}
                        onSelect={() => {}}
                        inert={inert}
                    />
                </Box>
                {platform === "ios" && bundleId && (
                    <Box
                        ref={uploadedRef}
                        marginTop={1}
                        flexGrow={1}
                        flexBasis={0}
                        flexDirection="column"
                        overflow="hidden"
                    >
                        <JobList
                            id="uploaded"
                            items={uploadedItems}
                            current={currentUpload}
                            columns={UPLOADED_COLUMNS}
                            drops={UPLOADED_DROPS}
                            compact
                            rowOf={uploadedRow}
                            actions={UPLOADED_ACTIONS}
                            actionsOf={(build) => ({ version: { onPress: () => openBrowser(build.url) } })}
                            empty={<NothingUploaded store={store} hasKey={hasKey} />}
                            width={Math.max(0, width - 4)}
                            fits={Math.max(1, uploadedHeight - LIST_CHROME)}
                            onSelect={setSelectedUpload}
                            inert={inert}
                        />
                    </Box>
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
                {platform === "ios"
                    ? "A build for the App Store, once built in Build, shows here"
                    : "A build as an AAB, once built in Build, shows here"}
            </Text>
        </Box>
    )
}
