import { statSync } from "node:fs"
import { relative } from "node:path"
import { useRef } from "react"
import { Box, Text, useBoxMetrics } from "ink"
import { installTarget } from "../../lib/builds.js"
import { dateText, formatBytes } from "../events.js"
import { errorPlace } from "../places.js"
import { theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Selectable } from "./Selectable.jsx"
import { Sentence } from "./Sentence.jsx"
import { Spinner } from "./DeviceList.jsx"
import { tildePath } from "../paths.js"
import { canReveal, reveal } from "../reveal.js"
import { JobList, LIST_CHROME, ROWS } from "./JobList.jsx"

// The columns of a build, on its first row: the status on the left, and the rest on the right, its
// platform, its type, when it started, its version and its build number, the last aligned to its
// right, each as wide as the longest of its title and its cells, with 4 for the space before it (see
// columnsOf). With less room, the table leaves out their build number, then their version, and then
// when they started.
const COLUMNS = [
    { name: "status", title: "STATUS", width: 15 },
    { name: "platform", title: "PLATFORM" },
    { name: "type", title: "TYPE" },
    { name: "created", title: "CREATED" },
    { name: "version", title: "VERSION" },
    { name: "build", title: "BUILD", right: true },
]
const DROPS = ["build", "version", "created"]

// The columns for the rows given: those on the right as wide as the longest of their title and their
// cells, and 4 for the space between them: JobList puts 2 before each, and this 2 more.
function columnsOf(rows) {
    return COLUMNS.map((column, index) =>
        index === 0
            ? column
            : {
                  ...column,
                  width: 4 + Math.max(column.title.length, ...rows.map((row) => String(row.cells[column.name] ?? "").length)),
              },
    )
}

// The actions of a build, on the right of its second row, in the order of Tab, after the link of
// its file, which is on the left of it (see actionsOf).
const ACTIONS = ["reveal", "cancel", "delete", "install"]
// What the table takes besides its list: its padding, and + Build, with a blank row over it.
const CHROME = 2 + LIST_CHROME + 2

// The last command of a build that ran "uno <name>", like build.
export const commandOf = (build, name) => build.commands?.findLast((command) => command.args[0] === name)

// The result of a build, once built: the one of its command, or, for one of the history, of its manifest.
export function resultOf(build) {
    if (build.result) return build.result
    const built = commandOf(build, "build")
    return built?.gotResult ? built.result : null
}

// The file a build made, once built: the .ipa, the .aab, the .apk, the .app or the site.
export function builtFile(build) {
    const data = resultOf(build)
    return data && (data.ipa ?? data.aab ?? data.apk ?? data.app ?? data.dir)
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
// colour, its version and its build number, and its second row, which is the file it made, with its
// size, the step it is on, why it failed, or the step it was on when cancelled.
function rowOf(build, dir, onAccount) {
    const last = build.commands?.at(-1)
    const data = resultOf(build)
    const file = builtFile(build)
    const error = last?.error ?? build.error
    // When it started: in its manifest, or, for one of the session, when its target did.
    const created = data?.created ?? build.created ?? build.started
    const step = { text: last?.step ?? "", color: theme.text.secondary }
    const status = (() => {
        switch (build.status) {
            case "running":
                return {
                    mark: <Spinner color={theme.highlight} />,
                    status: "Building…",
                    color: theme.highlight,
                    second: step,
                }
            case "stopping":
                return { mark: <Spinner color={theme.highlight} />, status: "Cancelling…", color: theme.highlight, second: step }
            case "exited":
                return {
                    mark: <Text color={theme.status.success}>✔</Text>,
                    status: "Built",
                    color: theme.text.secondary,
                    second: file ? { file, path: shownPath(dir, file), size: sizeOf(data, file) } : { text: "" },
                }
            case "failed":
                return {
                    mark: <Text color={theme.status.danger}>✖</Text>,
                    status: "Failed",
                    color: theme.status.danger,
                    second: {
                        text: error?.message ?? last?.failure ?? "",
                        color: theme.status.danger,
                        link: placeLink(errorPlace(error), onAccount),
                    },
                }
            default:
                return {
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
            created: created ? dateText(created, { time: false }) : "—",
            version: data?.version ?? "—",
            build: data?.buildNumber ?? "—",
        },
        colors: {
            status: status.color,
            platform: theme.text.primary,
            type: theme.text.secondary,
            created: theme.text.secondary,
            version: theme.text.secondary,
            build: theme.text.secondary,
        },
        bold: ["platform"],
        second: status.second,
    }
}

// The builds, newest first, those of the history of the project and those of the session, like a
// table (see JobList): STATUS, PLATFORM, TYPE, CREATED, VERSION and BUILD, and + Build under it, with
// how many there are. The first row of a build has its mark and its status on the left, and on the
// right its platform, its type, when it started, its version and its build number; the second, the
// file it made, relative to the project, as a link that shows it (see PathLink), with its size, or
// the step it is on, why it failed, in red, or the step it was on when cancelled, and on its right
// Delete, or Cancel while it builds (see actionsOf). With none yet, it says how to make one. It
// takes no more rows than its builds do, with + Build right under it, and scrolls once they do not
// fit. + Build waits while one builds. What goes to the stores is in the tab of Submit (see
// SubmitTable).
// builds: oldest first, the ones of the history and the targets of the builder (see Runner), with
// the type that buildTarget gives them. onCancel(key): cancels a build. onDelete(build): deletes
// one, without asking. onInstall(build): installs one and runs it, asking where. onNew: opens the dialog of + Build. inert: no focus, keys nor clicks.
export function BuildTable({ builds, dir, selected, onSelect, building, onCancel, onDelete, onInstall, onNew, onAccount, inert = false }) {
    const ref = useRef(null)
    const { width, height } = useBoxMetrics(ref)
    const newest = [...builds].reverse()
    const current = newest.find((build) => build.key === selected) ?? newest[0]
    // Every row, also those out of view, so that the columns do not change as it scrolls.
    const rows = newest.map((build) => rowOf(build, dir, onAccount))

    const count = `${builds.length} ${builds.length === 1 ? "build" : "builds"}`
    return (
        <Box ref={ref} flexGrow={1} flexBasis={0} flexDirection="column" paddingX={2} paddingY={1} overflow="hidden">
            <JobList
                items={newest}
                current={current}
                columns={columnsOf(rows)}
                drops={DROPS}
                rowOf={(build) => rows[newest.indexOf(build)]}
                actions={ACTIONS}
                actionsOf={(build) => actionsOf(build, { onCancel, onDelete, onInstall })}
                empty={<NothingBuilt onNew={building ? undefined : onNew} inert={inert} />}
                width={Math.max(0, width - 4)}
                fits={Math.max(1, Math.floor((height - CHROME + 1) / ROWS))}
                onSelect={onSelect}
                inert={inert}
            />
            {/* After the list, so that it comes after it and its actions with Tab. */}
            <Box flexShrink={0} marginTop={1} justifyContent="space-between" gap={2}>
                <Button id="build" label="+ Build" variant="tinted" disabled={building} inert={inert} onPress={onNew} />
                {builds.length > 0 && <Selectable lines={[{ text: count, color: theme.text.tertiary }]} />}
            </Box>
        </Box>
    )
}

// The actions of a build: Cancel while it builds, and else Delete, which deletes it, both danger
// buttons like Remove, and on its right Install & Run, for one that installs somewhere (see
// installTarget), which asks where and runs it there. reveal: the link of the file it made, once
// built (see PathLink).
function actionsOf(build, { onCancel, onDelete, onInstall }) {
    switch (build.status) {
        case "running":
            return { cancel: { label: "Cancel", variant: "danger", onPress: () => onCancel(build.key) } }
        case "stopping":
            return {}
        case "exited": {
            const file = builtFile(build)
            const installs = !installTarget(resultOf(build)).reason
            return {
                reveal: file && canReveal() && { onPress: () => reveal(file) },
                delete: { label: "Delete", variant: "danger", onPress: () => onDelete(build) },
                install: installs && { label: "Install & Run", variant: "tinted", onPress: () => onInstall(build) },
            }
        }
        default:
            return { delete: { label: "Delete", variant: "danger", onPress: () => onDelete(build) } }
    }
}

// The link of the second row of a failed build or upload to the place that fixes it, when one does.
export function placeLink(place, onAccount) {
    return place && onAccount ? { label: place.label, onPress: () => onAccount(place) } : undefined
}

// The table before anything is built, between its lines.
function NothingBuilt({ onNew, inert }) {
    return (
        <Box flexDirection="column" flexShrink={0} alignItems="center" paddingY={1} gap={1}>
            <Selectable align="center" lines={[{ text: "Nothing is built yet", color: theme.text.secondary }]} />
            <Box flexDirection="column">
                <Sentence align="center" inert={inert} parts={[{ link: "+ Build", onPress: onNew }, " builds the app"]} />
                <Selectable align="center" lines={[{ text: "for iOS, Android or the web", color: theme.text.tertiary }]} />
            </Box>
        </Box>
    )
}
