import { statSync } from "node:fs"
import { useEffect, useMemo, useRef, useState } from "react"
import { Box, Text, useBoxMetrics } from "ink"
import { ipaInfo } from "../../commands/publish/ios/ipa.mjs"
import { savedApiKeys } from "../../lib/credentials.js"
import { projectAab } from "../../lib/android.js"
import { projectIpa } from "../../lib/apple.js"
import { formatBytes } from "../events.js"
import { canReveal, reveal } from "../reveal.js"
import { theme } from "../theme.js"
import { builtFile, commandOf, shownPath } from "./BuildTable.jsx"
import { Spinner } from "./DeviceList.jsx"
import { JobList, LIST_CHROME, ROWS } from "./JobList.jsx"

// The columns of what goes to a store, on its first row, each with its width, which takes 2 for the
// space between it and the next: the status on the left, and the rest on the right. With less room,
// the table leaves out the version.
const COLUMNS = [
    { name: "status", title: "STATUS", width: 15 },
    { name: "platform", title: "PLATFORM", width: 14 },
    { name: "store", title: "STORE", min: 12, max: 20 },
    { name: "version", title: "VERSION", width: 12 },
]
const DROPS = ["version"]
// The actions of one, on the right of its second row, in the order of Tab, after the link of its
// file, which is on the left of it (see actionsOf).
const ACTIONS = ["reveal", "submit", "key", "cancel", "log"]
// What the table takes besides its list: its padding.
const CHROME = 2 + LIST_CHROME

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

// What a build that goes to a store is doing: building again, being uploaded, processed or
// cancelled, uploaded, failed, or ready to submit. upload is the last one of its platform, the one
// of this file, or one that still runs; building, the build that replaces it.
function stateOf(item, { builds, submits }) {
    const last = submits.find((target) => target.key === item.platform)
    const upload =
        last && (last.command || (last.file === item.file && last.mtime === item.mtime)) ? last : undefined
    const building = builds.find((build) => build.command && build.store === item.platform)
    if (upload?.command) {
        if (upload.status === "stopping") return { name: "cancelling", upload }
        return { name: upload.command.step === PROCESSING ? "processing" : "uploading", upload }
    }
    if (building) return { name: "building", upload, building }
    if (!upload) return { name: "ready" }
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
            platform: item.label,
            store: item.store,
            version: version === undefined ? "…" : (version ?? "—"),
        },
        colors: {
            status: shown.color,
            platform: theme.text.primary,
            store: theme.text.secondary,
            version: theme.text.secondary,
        },
        bold: ["platform"],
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

// The builds of the project that go to a store, like a table (see JobList): STATUS, PLATFORM, STORE
// and VERSION, one for each platform, the newest first. They are the files of the project, not
// the builds of the session, so that a build of another day, or of uno build in a terminal, is
// there too: the .ipa for the App Store, which Submit uploads to App Store Connect, for TestFlight,
// with uno upload, and the signed .aab of Android, which Google Play will take. Each build replaces
// the one of its kind, so there is one of each, which shows Building… while a build replaces it.
// The first row of one has its mark and its status on the left, and on the right its platform, its
// store and its version, which an .ipa says; the second, its file, relative to
// the project, as a link that shows it (see PathLink), with its size, or what its upload is doing,
// or why it failed, in red, and on its right its actions (see actionsOf). An upload is of the file
// it took: once a build replaces it, the new one is Ready. With none yet, it says what goes there.
// builds: the targets of the builder, with store, the platform of the build that goes to a store,
// for those that make one. submits: the targets of the uploads, by platform, each with the file it
// took and when it was written. onSubmit(item): uploads one. onCancel(key): cancels an upload.
// onLogs(id): opens the panel of the session on a command. onAccount: opens the screen of the
// account, which has the credentials. inert: no focus, keys nor clicks.
export function SubmitTable({ dir, builds, submits, selected, onSelect, onSubmit, onCancel, onLogs, onAccount, inert = false }) {
    const ref = useRef(null)
    const { width, height } = useBoxMetrics(ref)
    const [, setRead] = useState(0)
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
        return !info?.distribution || info.distribution === "app-store"
    })
    const context = { dir, builds, submits, hasKey, onSubmit, onCancel, onLogs, onAccount }
    return (
        <Box ref={ref} flexGrow={1} flexBasis={0} flexDirection="column" paddingX={2} paddingY={1} overflow="hidden">
            <JobList
                id="submit"
                items={shown}
                current={shown.includes(current) ? current : shown[0]}
                columns={COLUMNS}
                drops={DROPS}
                rowOf={(item) => rowOf(item, context)}
                actions={ACTIONS}
                actionsOf={(item) => actionsOf(item, context)}
                empty={<NothingToSubmit />}
                width={Math.max(0, width - 4)}
                fits={Math.max(1, Math.floor((height - CHROME + 1) / ROWS))}
                onSelect={onSelect}
                inert={inert}
            />
        </Box>
    )
}

// The table before there is anything to submit, between its lines.
function NothingToSubmit() {
    return (
        <Box flexDirection="column" flexShrink={0} alignItems="center" paddingY={1} gap={1}>
            <Text color={theme.text.secondary}>Nothing to submit yet</Text>
            <Box flexDirection="column" alignItems="center">
                <Text color={theme.text.tertiary}>A build of iOS for the App Store,</Text>
                <Text color={theme.text.tertiary}>or an AAB of Android, shows here</Text>
            </Box>
        </Box>
    )
}
