import { statSync } from "node:fs"
import { relative } from "node:path"
import { useEffect, useId, useRef, useState } from "react"
import { Box, Text, measureElement, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { durationText, formatBytes, timeText } from "../events.js"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Spinner } from "./DeviceList.jsx"
import { copyToClipboard } from "../clipboard.js"
import { tildePath } from "../paths.js"
import { canReveal, reveal } from "../reveal.js"
import { Rule } from "./Rule.jsx"

// The columns of a build, on its first row, each with its width, which takes 2 for the space
// between it and the next: the status on the left, and the rest on the right, the time last, aligned
// to its right. The type takes up to TYPE_MAX.
const COLUMNS = [
    { name: "status", title: "STATUS", width: 15 },
    { name: "platform", title: "PLATFORM", width: 14 },
    { name: "type", title: "TYPE" },
    { name: "version", title: "VERSION", width: 12 },
    { name: "started", title: "STARTED", width: 9 },
    { name: "time", title: "TIME", width: 12, right: true },
]
// The place of each column, by its name, which the selection goes by (see BuildList).
const COLUMN_INDEX = Object.fromEntries(COLUMNS.map((column, index) => [column.name, index]))
// What the mark before the status takes.
const MARK = 2
// The actions of a build, on the right of its second row, in the order of Tab, after the link of
// its file, which is on the left of it (see actionsOf).
const ACTIONS = ["reveal", "cancel", "log"]
// The most the type takes, which fits the longest of buildDetail, with the room left between the
// status and the rest; and the least: with less room, the table leaves out when they started, and
// then their version.
const TYPE_MAX = 28
const TYPE_MIN = 14
const DROPS = ["started", "version"]
// Each build takes two rows, and a blank one before the next.
const ROWS = 3
// What the table takes besides its builds: its padding, its titles, the lines over and under its
// builds, with a blank row inside each, and + Build, with a blank row over it.
const CHROME = 2 + 1 + 2 + 2 + 2
const WHEEL_STEP = 1
// How long Copied shows, once a drag copied what it selected.
const COPIED_FOR = 1500
// The background of the cells selected, as in Table.
const SELECTION = palette.brand[700]

// The last command of a build that ran "uno <name>", like build or upload.
const commandOf = (build, name) => build.commands?.findLast((command) => command.args[0] === name)

// How long it has run, as a clock: 0:42, 12:05.
const elapsedText = (ms) => {
    const seconds = Math.floor(ms / 1000)
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

// The size of a file, or null for a folder, like an .app or the site of the web, or one gone.
const sizes = new WeakMap()
function sizeOf(data, file) {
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
function shownPath(dir, file) {
    const inside = relative(dir, file)
    return inside && !inside.startsWith("..") ? inside : tildePath(file)
}

// What a row shows of a build (a target of the builder, see Runner): its mark, its status and its
// colour, its version, how long it took, and its second row, which is the file it made, with its
// size, the step it is on, why it failed, or the step it was on when cancelled.
function rowOf(build, dir) {
    const built = commandOf(build, "build")
    const upload = commandOf(build, "upload")
    const last = build.commands?.at(-1)
    const data = built?.gotResult ? built.result : null
    const file = data && (data.ipa ?? data.aab ?? data.apk ?? data.app ?? data.dir)
    const version = data?.version ? (data.buildNumber ? `${data.version} (${data.buildNumber})` : data.version) : "—"
    const time = build.ended ? durationText(build.ended - build.started) : elapsedText(Date.now() - build.started)
    const step = { text: last?.step ?? "", color: theme.text.secondary }
    const base = { version, time, file, timeColor: theme.text.tertiary }
    switch (build.status) {
        case "running":
            return {
                ...base,
                mark: <Spinner color={theme.highlight} />,
                status: upload?.running ? "Uploading…" : "Building…",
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
                // With --wait, upload ends once Apple has processed the build, or says it still is.
                status: upload?.gotResult ? (upload.result.state ? "In TestFlight" : "Processing") : "Built",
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
}

// The builds of the session, newest first, like a table: STATUS, PLATFORM, TYPE, VERSION, STARTED
// and TIME, in grey capitals, then the builds between two lines, two rows each, with a blank one
// between them, and + Build under it, with how many there are. The first row of a build has its
// mark and its status on the left, and on the right its platform, its type, its version, when it
// started and how long it took, or has run; the second, the file it made, relative to the project,
// as a link that shows it (see PathLink), with its size, or the step it is on, why it failed, in
// red, or the step it was on when cancelled, and on its right Log, and Cancel while it builds
// (see actionsOf), which every build shows, and Tab reaches on the chosen one. With less room, it
// leaves out when they started, and then their version. The chosen one, the newest until another
// is, has a raised background, which takes the brand tint while the table has the focus and a key
// was pressed (see focus.js); the one under the pointer lightens. A click chooses one, and so do
// ↑ ↓ with the focus; the wheel scrolls. A drag over the cells selects them and copies them, as in
// the tables of credentials (see Table), and Copied shows next to + Build for a moment. With none
// yet, it says how to make one. It takes no more rows than its builds do, with + Build right under
// it, and scrolls once they do not fit. + Build waits while one builds.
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
    const [copied, setCopied] = useState(null)

    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(null), COPIED_FOR)
        return () => clearTimeout(timer)
    }, [copied])

    // The time of what builds goes on every second.
    useEffect(() => {
        if (!running) return
        const timer = setInterval(() => setTick((tick) => tick + 1), 1000)
        return () => clearInterval(timer)
    }, [running])

    const count = `${builds.length} ${builds.length === 1 ? "build" : "builds"}`
    return (
        <Box ref={ref} flexGrow={1} flexBasis={0} flexDirection="column" paddingX={2} paddingY={1} overflow="hidden">
            <BuildList
                builds={newest}
                dir={dir}
                current={current}
                width={Math.max(0, width - 4)}
                fits={Math.max(1, Math.floor((height - CHROME + 1) / ROWS))}
                onSelect={onSelect}
                onCancel={onCancel}
                onLogs={onLogs}
                onCopied={() => setCopied({})}
                inert={inert}
            />
            {/* After the list, so that it comes after it and its actions with Tab. */}
            <Box flexShrink={0} marginTop={1} justifyContent="space-between" gap={2}>
                <Box gap={2}>
                    <Button id="build" label="+ Build" variant="tinted" disabled={building} inert={inert} onPress={onNew} />
                    {copied && <Text color={theme.status.success}>Copied</Text>}
                </Box>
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
            const data = commandOf(build, "build")?.result
            const file = data && (data.ipa ?? data.aab ?? data.apk ?? data.app ?? data.dir)
            return { reveal: file && canReveal() && { onPress: () => reveal(file) }, log }
        }
        default:
            return { log }
    }
}

// The columns that fit in width, with the type at least TYPE_MIN wide (see DROPS).
function layoutOf(width) {
    // The padding of a row, its mark, and its columns.
    const widthOf = (columns) => 2 + MARK + columns.reduce((sum, column) => sum + (column.width ?? 0), 0)
    let columns = COLUMNS
    for (const name of DROPS) {
        if (width - widthOf(columns) >= TYPE_MIN) break
        columns = columns.filter((column) => column.name !== name)
    }
    return { columns }
}

// The rows of the builds (see BuildTable), which scroll, fits of them at a time. Its focus, and
// that of the actions of the chosen build, are its own, kept here instead of in each button, like
// the Stop of DeviceList: Ink goes through what takes focus in the order it showed up, so a button
// that shows when another build is chosen would come last. With the focus, Enter or Space press the
// action. The actions of the others take clicks only. With no builds it takes no focus. A drag over the cells selects them, from the one it
// starts in to the one under the pointer, like a spreadsheet does, and copies them when the button
// is released, as Table does: a tab between the cells of a row, and a row a line. The second row of
// a build is one cell under all the columns, which copies the whole path of the file it made.
// onCopied: called once it copied.
function BuildList({ builds, dir, current, width, fits, onSelect, onCancel, onLogs, onCopied, inert }) {
    const id = useId()
    const { focus } = useFocusManager()
    const { isFocused } = useFocus({ id, isActive: !inert && builds.length > 0 })
    const focusVisible = useFocusVisible()
    const showsFocus = isFocused && focusVisible
    const viewportRef = useRef(null)
    const rowRefs = useRef(new Map())
    const [hovered, setHovered] = useState(null)
    const [offset, setOffset] = useState(0)
    const layout = layoutOf(width)
    const cells = useRef(new Map())
    const [selection, setSelection] = useState(null)
    const drag = useRef(null)

    // A new build moves the rows the selection was of.
    useEffect(() => setSelection(null), [builds.length])

    const byName = current ? actionsOf(current, { onCancel, onLogs }) : {}
    // Those the chosen build has, in the order of Tab.
    const actions = ACTIONS.map((name) => byName[name]).filter(Boolean)
    // One focus for each action there can be, in order, after that of the list: always one for
    // each, so that the hooks are the same on every render.
    const slots = ACTIONS.map((_, index) =>
        useFocus({ id: `${id}:action:${index}`, isActive: !inert && index < actions.length }),
    )
    const focusedAction = slots.findIndex((slot) => slot.isFocused)

    // An action that goes away, like Cancel once the build ends, leaves its focus to the list.
    useEffect(() => {
        if (focusedAction >= actions.length) focus(id)
    }, [actions.length])

    const maxOffset = Math.max(0, builds.length - fits)
    const top = Math.min(offset, maxOffset)
    const index = builds.indexOf(current)

    const choose = (next) => {
        if (next < 0 || next >= builds.length) return
        onSelect(builds[next].key)
        if (next < top) setOffset(next)
        else if (next >= top + fits) setOffset(next - fits + 1)
    }

    useInput(
        (_input, key) => {
            if (key.upArrow) choose(index - 1)
            else if (key.downArrow) choose(index + 1)
        },
        { isActive: isFocused && !inert },
    )

    useInput(
        (input, key) => {
            const action = actions[focusedAction]
            if ((key.return || input === " ") && !action.disabled) action.onPress()
        },
        { isActive: focusedAction >= 0 && focusedAction < actions.length && !inert },
    )

    const at = (event) => [...rowRefs.current].find(([, node]) => isInside({ current: node }, event))?.[0] ?? null

    // The cell under the pointer, as { row, from, to, value } (see cellRef).
    const cellAt = ({ x, y }) => {
        for (const cell of cells.current.values()) {
            const box = measureElement(cell.node)
            if (x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height) return cell
        }
        return null
    }

    useMouse((event) => {
        if (inert) {
            if (hovered) setHovered(null)
            return
        }
        if (event.type === "move") {
            const key = at(event)
            if (key !== hovered) setHovered(key)
        } else if (event.type === "down" && event.button === "left") {
            setSelection(null)
            const cell = cellAt(event)
            drag.current = cell && { anchor: cell, head: cell, moved: false }
            const key = at(event)
            if (key === null) return
            onSelect(key)
            // A click on an action presses it, and leaves the focus where it was.
            if (focusedAction < 0) focus(id)
        } else if (event.type === "drag" && drag.current) {
            const cell = cellAt(event)
            if (!cell) return
            drag.current = { ...drag.current, head: cell, moved: true }
            setSelection({ anchor: drag.current.anchor, head: cell })
        } else if (event.type === "up" && drag.current) {
            const { anchor, head, moved } = drag.current
            drag.current = null
            if (!moved) return
            const text = selectedText(cells.current, { anchor, head })
            if (!text) return
            copyToClipboard(text)
            onCopied()
        } else if (isInside(viewportRef, event)) {
            if (event.type === "wheelUp") setOffset(Math.max(0, top - WHEEL_STEP))
            else if (event.type === "wheelDown") setOffset(Math.min(maxOffset, top + WHEEL_STEP))
        }
    })

    // The ref of a cell, which the selection knows by its row, two for each build, and the columns it
    // is under, from and to, by their place in COLUMNS; and what it copies.
    const cellRef = (key, cell) => (node) =>
        node ? cells.current.set(key, { ...cell, node }) : cells.current.delete(key)

    // Whether an action has the focus, which only those of the chosen build take.
    const focusedOn = (action) => Boolean(action) && actions.includes(action) && slots[actions.indexOf(action)].isFocused

    return (
        <Box flexShrink={1} flexDirection="column" overflow="hidden">
            <Columns
                layout={layout}
                color={theme.text.tertiary}
                cells={{ status: "STATUS", platform: "PLATFORM", type: "TYPE", version: "VERSION", started: "STARTED", time: "TIME" }}
            />
            <Rule dashed={showsFocus} />
            {builds.length === 0 ? (
                <NothingBuilt />
            ) : (
                <Box ref={viewportRef} flexShrink={1} flexDirection="column" overflow="hidden" paddingY={1} gap={1}>
                    {builds.slice(top, top + fits).map((build, shown) => {
                        const row = rowOf(build, dir)
                        const isCurrent = build === current
                        const own = isCurrent ? byName : actionsOf(build, { onCancel, onLogs })
                        // Its two rows in the grid of the selection.
                        const first = (top + shown) * 2
                        const second = { row: first + 1, from: 0, to: COLUMNS.length - 1, value: row.second.file ?? row.second.text }
                        const background = isCurrent
                            ? showsFocus
                                ? palette.brand[950]
                                : theme.bg.overlay
                            : hovered === build.key
                              ? theme.bg.raised
                              : undefined
                        return (
                            <Box
                                key={build.key}
                                ref={(node) => (node ? rowRefs.current.set(build.key, node) : rowRefs.current.delete(build.key))}
                                flexDirection="column"
                                flexShrink={0}
                                backgroundColor={background}
                            >
                                <Columns
                                    layout={layout}
                                    mark={row.mark}
                                    cells={{
                                        status: row.status,
                                        platform: build.label,
                                        type: build.type ?? build.detail,
                                        version: row.version,
                                        started: timeText(build.started).slice(0, 5),
                                        time: row.time,
                                    }}
                                    colors={{
                                        status: row.color,
                                        platform: theme.text.primary,
                                        type: theme.text.secondary,
                                        version: theme.text.secondary,
                                        started: theme.text.tertiary,
                                        time: row.timeColor,
                                    }}
                                    bold={["platform"]}
                                    select={{
                                        ref: (name, value) =>
                                            cellRef(`${build.key}:${name}`, {
                                                row: first,
                                                from: COLUMN_INDEX[name],
                                                to: COLUMN_INDEX[name],
                                                value,
                                            }),
                                        within: (name) =>
                                            within(selection, { row: first, from: COLUMN_INDEX[name], to: COLUMN_INDEX[name] }),
                                    }}
                                />
                                <Box height={1} paddingLeft={1 + MARK} paddingRight={1} overflow="hidden">
                                    <Box
                                        ref={cellRef(`${build.key}:second`, second)}
                                        flexShrink={1}
                                        minWidth={0}
                                        overflow="hidden"
                                        gap={2}
                                        backgroundColor={within(selection, second) ? SELECTION : undefined}
                                    >
                                        {row.second.path !== undefined ? (
                                            <>
                                                <PathLink
                                                    path={row.second.path}
                                                    file={row.second.file}
                                                    focused={focusedOn(own.reveal)}
                                                    inert={inert}
                                                />
                                                {row.second.size && (
                                                    <Box flexShrink={0}>
                                                        <Text color={theme.text.tertiary}>{row.second.size}</Text>
                                                    </Box>
                                                )}
                                            </>
                                        ) : (
                                            <Text color={row.second.color} wrap="truncate-end">
                                                {row.second.text}
                                            </Text>
                                        )}
                                    </Box>
                                    <Box flexGrow={1} minWidth={2} />
                                    <Box flexShrink={0} gap={2}>
                                        {["cancel", "log"].map(
                                            (name) =>
                                                own[name] && (
                                                    <Button
                                                        key={name}
                                                        label={own[name].label}
                                                        variant="link"
                                                        focusable={false}
                                                        focused={focusedOn(own[name])}
                                                        inert={inert}
                                                        onPress={own[name].onPress}
                                                    />
                                                ),
                                        )}
                                    </Box>
                                </Box>
                            </Box>
                        )
                    })}
                </Box>
            )}
            <Rule dashed={showsFocus} />
        </Box>
    )
}

// Whether a cell, { row, from, to }, is in the selection, { anchor, head }: in its rows, and under
// one of its columns, which a cell under all of them, like the second row of a build, takes whole.
function within(selection, cell) {
    if (!selection) return false
    const { anchor, head } = selection
    return (
        cell.row >= Math.min(anchor.row, head.row) &&
        cell.row <= Math.max(anchor.row, head.row) &&
        cell.to >= Math.min(anchor.from, head.from) &&
        cell.from <= Math.max(anchor.to, head.to)
    )
}

// What the cells selected copy, as Table does: a row a line, its cells with a tab between them.
function selectedText(cells, selection) {
    const rows = new Map()
    for (const cell of cells.values()) {
        if (!within(selection, cell) || !cell.value) continue
        if (!rows.has(cell.row)) rows.set(cell.row, [])
        rows.get(cell.row).push(cell)
    }
    return [...rows.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, row]) =>
            row
                .sort((a, b) => a.from - b.from)
                .map((cell) => cell.value)
                .join("\t"),
        )
        .join("\n")
}

// The file a build made, as its path, which is a link that shows it in the file manager of the
// system, selected in its folder (see reveal.js): underlined, in the cyan of the links of the web
// (see the url Button), which lightens to mist under the pointer, and bold with the focus once a key
// was pressed (see focus.js). A click on it shows it, once released over it, like a Button; not a
// drag, which selects (see BuildList). Where there is no desktop to show it on, like over SSH, it
// is only its path, in grey. focused: whether it has the focus, which BuildList keeps.
function PathLink({ path, file, focused, inert }) {
    const ref = useRef(null)
    const pressed = useRef(false)
    const [hovered, setHovered] = useState(false)
    const focusVisible = useFocusVisible()
    const link = canReveal()

    useMouse((event) => {
        if (inert || !link) {
            if (hovered) setHovered(false)
            return
        }
        const inside = isInside(ref, event)
        if (event.type === "move" || event.type === "drag") {
            if (event.type === "drag") pressed.current = false
            if (inside !== hovered) setHovered(inside)
        } else if (event.type === "down" && event.button === "left" && inside) {
            pressed.current = true
        } else if (event.type === "up" && pressed.current) {
            pressed.current = false
            if (inside) reveal(file)
        }
    })

    return (
        <Box ref={ref} flexShrink={1} overflow="hidden">
            <Text
                color={link ? (hovered ? palette.mist : palette.cyan) : theme.text.tertiary}
                underline={link}
                bold={link && focused && focusVisible}
                wrap="truncate-start"
            >
                {path}
            </Text>
        </Box>
    )
}

// A row of the columns of the table that fit (see layoutOf), for its titles and for the first row
// of each build: the status on the left, and the rest on the right. Its type takes up to TYPE_MAX,
// and loses its end with less room. bold: the names of the cells in bold. select: for the rows of builds, ref(name, value), the ref of
// the text of a cell, which the selection knows it by, and within(name), whether it is selected,
// which gives it the background of the selection, as wide as its text.
function Columns({ layout, mark = null, cells, colors = {}, color, bold = [], select = null }) {
    const text = (name) => (
        <Box
            ref={select?.ref(name, cells[name] === "—" ? null : cells[name])}
            flexShrink={1}
            minWidth={0}
            overflow="hidden"
            backgroundColor={select?.within(name) ? SELECTION : undefined}
        >
            <Text color={colors[name] ?? color} bold={bold.includes(name)} wrap="truncate-end">
                {cells[name]}
            </Text>
        </Box>
    )
    const [status, ...rest] = layout.columns
    return (
        <Box height={1} flexShrink={0} paddingX={1}>
            <Box width={MARK} flexShrink={0}>
                {mark}
            </Box>
            <Box width={status.width} flexShrink={0} paddingRight={2}>
                {text(status.name)}
            </Box>
            <Box flexGrow={1} />
            {rest.map((column) =>
                column.width ? (
                    <Box
                        key={column.name}
                        width={column.width}
                        flexShrink={0}
                        justifyContent={column.right ? "flex-end" : "flex-start"}
                        paddingLeft={2}
                    >
                        {text(column.name)}
                    </Box>
                ) : (
                    <Box key={column.name} flexShrink={1} flexBasis={TYPE_MAX} paddingLeft={2} overflow="hidden">
                        {text(column.name)}
                    </Box>
                ),
            )}
        </Box>
    )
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
