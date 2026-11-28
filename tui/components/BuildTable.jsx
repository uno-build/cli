import { statSync } from "node:fs"
import { relative } from "node:path"
import { useEffect, useRef, useState } from "react"
import { Box, Text, useBoxMetrics } from "ink"
import { durationText, formatBytes, timeText } from "../events.js"
import { theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Spinner } from "./DeviceList.jsx"
import { tildePath } from "../paths.js"
import { canReveal, reveal } from "../reveal.js"
import { JobList, LIST_CHROME, ROWS } from "./JobList.jsx"

// The columns of a build, on its first row, each with its width, which takes 2 for the space
// between it and the next: the status on the left, and the rest on the right, the time last, aligned
// to its right. The type takes from 14 to 28, which fits the longest of buildDetail; with less room,
// the table leaves out when they started, and then their version.
const COLUMNS = [
    { name: "status", title: "STATUS", width: 15 },
    { name: "platform", title: "PLATFORM", width: 14 },
    { name: "type", title: "TYPE", min: 14, max: 28 },
    { name: "version", title: "VERSION", width: 12 },
    { name: "started", title: "STARTED", width: 9 },
    { name: "time", title: "TIME", width: 12, right: true },
]
const DROPS = ["started", "version"]
// The actions of a build, on the right of its second row, in the order of Tab, after the link of
// its file, which is on the left of it (see actionsOf).
const ACTIONS = ["reveal", "cancel", "log"]
// What the table takes besides its list: its padding, and + Build, with a blank row over it.
const CHROME = 2 + LIST_CHROME + 2

// The last command of a build that ran "uno <name>", like build.
export const commandOf = (build, name) => build.commands?.findLast((command) => command.args[0] === name)

// The file a build made, once built: the .ipa, the .aab, the .apk, the .app or the site.
export function builtFile(build) {
    const built = commandOf(build, "build")
    const data = built?.gotResult ? built.result : null
    return data && (data.ipa ?? data.aab ?? data.apk ?? data.app ?? data.dir)
}

// How long it has run, as a clock: 0:42, 12:05.
const elapsedText = (ms) => {
    const seconds = Math.floor(ms / 1000)
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

// The size of a file, or null for a folder, like an .app or the site of the web, or one gone.
const sizes = new WeakMap()
export function sizeOf(data, file) {
    if (!sizes.has(data)) {
        let size = null
        try {
            const stat = statSync(file)
            if (stat.isFile()) size = formatBytes(stat.size)
        } catch {
            // Moved or deleted since.
        }
        sizes.set(data, size)
    }
    return sizes.get(data)
}

// A file as short as it reads from the folder of the project, or else whole, from ~.
export function shownPath(dir, file) {
    const inside = relative(dir, file)
    return inside && !inside.startsWith("..") ? inside : tildePath(file)
}

// What a row shows of a build (a target of the builder, see Runner): its mark, its status and its
// colour, its version, how long it took, and its second row, which is the file it made, with its
// size, the step it is on, why it failed, or the step it was on when cancelled.
function rowOf(build, dir) {
    const built = commandOf(build, "build")
    const last = build.commands?.at(-1)
    const data = built?.gotResult ? built.result : null
    const file = builtFile(build)
    const version = data?.version ? (data.buildNumber ? `${data.version} (${data.buildNumber})` : data.version) : "—"
    const time = build.ended ? durationText(build.ended - build.started) : elapsedText(Date.now() - build.started)
    const step = { text: last?.step ?? "", color: theme.text.secondary }
    const base = { version, time, timeColor: theme.text.tertiary }
    const status = (() => {
        switch (build.status) {
            case "running":
                return {
                    ...base,
                    mark: <Spinner color={theme.highlight} />,
                    status: "Building…",
                    color: theme.highlight,
                    timeColor: theme.highlight,
                    second: step,
                }
            case "stopping":
                return { ...base, mark: <Spinner color={theme.highlight} />, status: "Cancelling…", color: theme.highlight, timeColor: theme.highlight, second: step }
            case "exited":
                return {
                    ...base,
                    mark: <Text color={theme.status.success}>✔</Text>,
                    status: "Built",
                    color: theme.text.secondary,
                    second: file ? { file, path: shownPath(dir, file), size: sizeOf(data, file) } : { text: "" },
                }
            case "failed":
                return {
                    ...base,
                    mark: <Text color={theme.status.danger}>✖</Text>,
                    status: "Failed",
                    color: theme.status.danger,
                    second: { text: last?.error?.message ?? last?.failure ?? "", color: theme.status.danger },
                }
            default:
                return {
                    ...base,
                    mark: <Text color={theme.text.disabled}>•</Text>,
                    status: "Cancelled",
                    color: theme.text.tertiary,
                    second: { ...step, color: theme.text.tertiary },
                }
        }
    })()
    return {
        mark: status.mark,
        cells: {
            status: status.status,
            platform: build.label,
            type: build.type ?? build.detail,
            version: status.version,
            started: timeText(build.started).slice(0, 5),
            time: status.time,
        },
        colors: {
            status: status.color,
            platform: theme.text.primary,
            type: theme.text.secondary,
            version: theme.text.secondary,
            started: theme.text.tertiary,
            time: status.timeColor,
        },
        bold: ["platform"],
        second: status.second,
    }
}

// The builds of the session, newest first, like a table (see JobList): STATUS, PLATFORM, TYPE,
// VERSION, STARTED and TIME, and + Build under it, with how many there are. The first row of a build
// has its mark and its status on the left, and on the right its platform, its type, its version,
// when it started and how long it took, or has run; the second, the file it made, relative to the
// project, as a link that shows it (see PathLink), with its size, or the step it is on, why it
// failed, in red, or the step it was on when cancelled, and on its right Log, and Cancel while it
// builds (see actionsOf). With none yet, it says how to make one. It takes no more rows than its
// builds do, with + Build right under it, and scrolls once they do not fit. + Build waits while one
// builds. What goes to the stores is in the tab of Submit (see SubmitTable).
// builds: the targets of the builder (see Runner), oldest first, with the type that buildTarget
// gives them. onCancel(key): cancels a build. onLogs(id): opens the panel of the session on a
// command. onNew: opens the dialog of + Build. inert: no focus, keys nor clicks.
export function BuildTable({ builds, dir, selected, onSelect, building, onCancel, onLogs, onNew, inert = false }) {
    const ref = useRef(null)
    const { width, height } = useBoxMetrics(ref)
    const newest = [...builds].reverse()
    const current = newest.find((build) => build.key === selected) ?? newest[0]
    const running = builds.some((build) => build.command)
    const [, setTick] = useState(0)
    // The time of what builds goes on every second.
    useEffect(() => {
        if (!running) return
        const timer = setInterval(() => setTick((tick) => tick + 1), 1000)
        return () => clearInterval(timer)
    }, [running])

    const count = `${builds.length} ${builds.length === 1 ? "build" : "builds"}`
    return (
        <Box ref={ref} flexGrow={1} flexBasis={0} flexDirection="column" paddingX={2} paddingY={1} overflow="hidden">
            <JobList
                items={newest}
                current={current}
                columns={COLUMNS}
                drops={DROPS}
                rowOf={(build) => rowOf(build, dir)}
                actions={ACTIONS}
                actionsOf={(build) => actionsOf(build, { onCancel, onLogs })}
                empty={<NothingBuilt />}
                width={Math.max(0, width - 4)}
                fits={Math.max(1, Math.floor((height - CHROME + 1) / ROWS))}
                onSelect={onSelect}
                inert={inert}
            />
            {/* After the list, so that it comes after it and its actions with Tab. */}
            <Box flexShrink={0} marginTop={1} justifyContent="space-between" gap={2}>
                <Button id="build" label="+ Build" variant="tinted" disabled={building} inert={inert} onPress={onNew} />
                {builds.length > 0 && <Text color={theme.text.tertiary}>{count}</Text>}
            </Box>
        </Box>
    )
}

// The actions of a build: Log, which opens its last command in the panel of the session, and Cancel
// while it builds. reveal: the link of the file it made, once built (see PathLink).
function actionsOf(build, { onCancel, onLogs }) {
    const last = build.commands?.at(-1)
    const log = last && { label: "Log", onPress: () => onLogs(last.id) }
    switch (build.status) {
        case "running":
            return { cancel: { label: "Cancel", onPress: () => onCancel(build.key) }, log }
        case "exited": {
            const file = builtFile(build)
            return { reveal: file && canReveal() && { onPress: () => reveal(file) }, log }
        }
        default:
            return { log }
    }
}

// The table before anything is built, between its lines.
function NothingBuilt() {
    return (
        <Box flexDirection="column" flexShrink={0} alignItems="center" paddingY={1} gap={1}>
            <Text color={theme.text.secondary}>Nothing is built yet</Text>
            <Box flexDirection="column" alignItems="center">
                <Text color={theme.text.tertiary}>
                    <Text color={theme.brand.text}>+ Build</Text> builds the app
                </Text>
                <Text color={theme.text.tertiary}>for iOS, Android or the web</Text>
            </Box>
        </Box>
    )
}
