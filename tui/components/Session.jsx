// The commands of uno the TUI runs, under everything (see session.js): the bar at the bottom says
// which one goes on, and a click on it opens the panel over the screen, with every command of the
// session on the left and the log of the one chosen on the right.
import { useEffect, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { copies } from "../clipboard.js"
import { durationText, timeText } from "../events.js"
import { useFocusVisible } from "../focus.js"
import { boxOf, isInside, useMouse } from "../mouse.js"
import { summaryOf, useChanges, useSession } from "../session.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Spinner } from "./DeviceList.jsx"
import { LogView } from "./LogView.jsx"
import { Rule, VerticalRule } from "./Rule.jsx"
import { Selectable } from "./Selectable.jsx"

// The rows of the bar: the command between two lines, the last of which takes the margin of the
// screen, at the bottom of the window.
export const BAR_ROWS = 3
// How long a command that ended well keeps its colour in the list, before it goes grey.
const FRESH_FOR = 4000
// How long the bar says what was copied.
const COPIED_FOR = 2000
const WHEEL_STEP = 3

// The rows of the panel, over the bar, of the rows of the screen above it: two thirds of the whole,
// and never less than 12, where they fit.
export const panelHeight = (rows, screenRows) => Math.min(screenRows, Math.max(12, Math.round(rows * (2 / 3))))

// The command the bar shows: the last one started of those that run, but uno run, which runs until
// it is stopped and would hold the bar all the time, or else the last one started.
const shownCommand = (commands) => commands.findLast((command) => command.running && command.args[0] !== "run") ?? commands.at(-1) ?? null

const clock = (time) => timeText(time).slice(0, 8)

// How long it has run, to the second, which is how often the bar counts.
const elapsedText = (ms) => (ms < 60_000 ? `${Math.floor(ms / 1000)} s` : durationText(ms))

// How a command went, for the right of the bar and of its log: what goes on, or how it ended and how
// long it took, in the colour of that.
function statusOf(command) {
    const took = command.ended && durationText(command.ended - command.started)
    switch (command.status) {
        case "running":
            return { text: elapsedText(Date.now() - command.started), color: theme.text.tertiary }
        case "stopping":
            return { text: "Stopping…", color: theme.highlight }
        case "exited":
            return { text: `Done in ${took}`, color: theme.text.tertiary }
        case "failed":
            return { text: `Failed in ${took}`, color: theme.status.danger }
        default:
            return { text: "Stopped", color: theme.text.tertiary }
    }
}

// What goes before a command: while it runs, an orange dot; ✔ once it ended well, in green while
// fresh, ✖ when it failed, and a grey dot once stopped, like the marks of the steps in a log.
// bar: as the bar has it, with a spinner while it runs, and all in grey, not to draw the eye.
function Mark({ command, fresh = false, bar = false }) {
    const color = (own) => (bar ? theme.text.tertiary : own)
    if (command.running) return bar ? <Spinner color={color()} /> : <Text color={theme.highlight}>•</Text>
    if (command.status === "exited") return <Text color={color(fresh ? theme.status.success : theme.text.tertiary)}>✔</Text>
    if (command.status === "failed") return <Text color={color(theme.status.danger)}>✖</Text>
    return <Text color={color(theme.text.disabled)}>•</Text>
}

// The bar at the bottom of the TUI, between two lines: the command that goes on, as it was run (see
// shownCommand), with its mark, cut at the end where it does not fit, and on the right how many
// others run, how
// long it has run or how it ended, and ↑ Logs, which opens the panel, or ↓ Close, which closes it,
// once open. Its background is raised, like that of the panel. A click anywhere
// on it opens or closes it, and so do Enter and Space with the focus, which it takes with Tab,
// underlining Logs once a key is pressed (see focus.js).
// onToggle: with the id of the command it shows, for the panel to open on it.
// inert: it takes no focus, keys nor clicks, like while a dialog is open; it still shows what runs.
export function CommandBar({ open, onToggle, inert = false }) {
    const commands = useSession()
    const shown = shownCommand(commands)
    const others = commands.filter((command) => command.running && command !== shown).length
    const { isFocused } = useFocus({ id: "session-bar", isActive: !inert })
    const focusVisible = useFocusVisible()
    const ref = useRef(null)
    const pressedRef = useRef(false)
    const [hovered, setHovered] = useState(false)
    const [, setTick] = useState(0)

    // It counts every second while the command runs.
    useEffect(() => {
        if (!shown?.running) return
        const timer = setInterval(() => setTick((tick) => tick + 1), 1000)
        return () => clearInterval(timer)
    }, [shown, shown?.status])

    useInput(
        (input, key) => {
            if (key.return || input === " ") onToggle(shown?.id)
        },
        { isActive: isFocused && !inert },
    )

    useMouse((event) => {
        if (inert) {
            if (hovered) setHovered(false)
            return
        }
        const inside = isInside(ref, event)
        if (event.type === "move" || event.type === "drag") setHovered(inside)
        if (event.type === "down" && event.button === "left" && inside) pressedRef.current = true
        else if (event.type === "up" && pressedRef.current) {
            pressedRef.current = false
            if (inside) onToggle(shown?.id)
        }
    })

    const status = shown && statusOf(shown)
    return (
        <Box ref={ref} flexDirection="column" flexShrink={0} backgroundColor={theme.bg.raised}>
            <Rule marginX={1} />
            <Box height={1} paddingX={2} gap={2} justifyContent="space-between">
                <Box flexGrow={1} flexShrink={1} flexBasis={0} gap={1} overflow="hidden">
                    {shown && <Mark command={shown} bar />}
                    <Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
                        {/* In grey, like its mark, not to draw the eye from the screen above. */}
                        <Text color={theme.text.tertiary} wrap="truncate-end">
                            {shown ? shown.text : "No commands run yet"}
                        </Text>
                    </Box>
                </Box>
                <Box flexShrink={0} gap={2}>
                    {others > 0 && <Text color={theme.highlight}>+{others} running</Text>}
                    {status && <Text color={status.color}>{status.text}</Text>}
                    <Text
                        color={inert ? theme.text.disabled : hovered ? palette.brand[200] : theme.brand.text}
                        underline={isFocused && focusVisible}
                    >
                        {open ? "↓ Close" : "↑ Logs"}
                    </Text>
                </Box>
            </Box>
            <Rule marginX={1} />
        </Box>
    )
}

// What the selection says, on a row of its own over the bar, or over the panel while it is open,
// centred, over what is there, which it hides only while it shows: while something is selected,
// that a click on it copies it, in grey, and once anything in the TUI copies, what it copied, in
// green, for a moment (see clipboard.js), like a toast.
// top: the row it goes on. width: of the screen, which it is centred in.
export function SelectionToast({ top, width }) {
    const [copied, setCopied] = useState(null)
    const [selecting, setSelecting] = useState(false)

    useEffect(() => {
        const hear = (said) => setCopied({ said })
        copies.on("copy", hear)
        copies.on("selection", setSelecting)
        return () => {
            copies.off("copy", hear)
            copies.off("selection", setSelecting)
        }
    }, [])

    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(null), COPIED_FOR)
        return () => clearTimeout(timer)
    }, [copied])

    const toast = copied
        ? { text: `✔ ${copied.said}`, color: theme.status.success }
        : selecting && { text: "Click the selection to copy", color: theme.text.secondary }
    if (!toast) return null
    return (
        <Box position="absolute" top={top} left={0} width={width} height={1} justifyContent="center">
            <Text color={toast.color}>{toast.text}</Text>
        </Box>
    )
}

// The panel of the session, over the screen and over the bar, which closes it: every command run,
// on the left, and the log of the one chosen on the right, which is that of the bar when it
// opens, with how it went and when it started over its log, and Stop while it runs, which stops it
// like Ctrl+C, also when it is a target of the screen, which then says it stopped. Its background
// is raised, a step lighter than the screen, which it goes over. Esc closes it, and so does a click
// on the screen above it.
// top, width, height: where it goes, over the screen. initial: the id of the command chosen first.
export function SessionPanel({ top, width, height, initial, onClose }) {
    const commands = useSession()
    const [selected, setSelected] = useState(initial ?? null)
    const current = commands.find((command) => command.id === selected) ?? commands.at(-1) ?? null
    // Its lines, which arrive between the changes of the session.
    useChanges(current)
    const { focus } = useFocusManager()
    const ref = useRef(null)

    useEffect(() => {
        focus(commands.length > 0 ? "session-list" : "session-log")
    }, [])

    useInput((_input, key) => {
        if (key.escape) onClose()
    })

    useMouse((event) => {
        if (event.type !== "down" || event.button !== "left") return
        const box = boxOf(ref)
        if (box && event.y < box.y) onClose()
    })

    const listWidth = Math.min(64, Math.max(28, Math.floor(width * 0.4)))
    const status = current && statusOf(current)
    return (
        <Box
            ref={ref}
            position="absolute"
            top={top}
            left={0}
            width={width}
            height={height}
            flexDirection="column"
            backgroundColor={theme.bg.raised}
        >
            <Rule marginX={1} />
            <Box flexGrow={1} flexBasis={0} flexDirection="row" paddingX={2} paddingBottom={1} overflow="hidden">
                <CommandList commands={commands} selected={current?.id} onSelect={setSelected} width={listWidth} />
                <VerticalRule marginX={2} background={theme.bg.raised} />
                <LogView
                    id="session-log"
                    source={current?.id}
                    title={current ? current.text : "Log"}
                    right={
                        current && (
                            <Box gap={2}>
                                <Selectable
                                    lines={[
                                        {
                                            pieces: [
                                                { text: current.status === "running" ? "Running" : status.text, color: status.color },
                                                { text: ` · ${clock(current.started)}`, color: theme.text.tertiary },
                                            ],
                                        },
                                    ]}
                                />
                                {current.status === "running" && (
                                    <Button id="session-stop" label="Stop" variant="tinted" onPress={() => current.stop()} />
                                )}
                            </Box>
                        )
                    }
                    lines={current?.lines ?? []}
                    empty={<NothingRan />}
                    flexGrow={1}
                />
            </Box>
        </Box>
    )
}

// The commands of the session, a row each, the last one at the bottom, like the history of a shell:
// its mark, when it started, and its summary, with its command in white (see summaryOf). The chosen
// one has a lighter background than the panel, which takes the brand tint while the list has the
// focus and a key was pressed (see focus.js), and the one under the pointer lightens less. A click chooses one, and so
// do ↑ ↓ with the focus; a drag selects what they say (see Selectable). The wheel scrolls it; it follows the end unless scrolled up.
function CommandList({ commands, selected, onSelect, width }) {
    const { isFocused } = useFocus({ id: "session-list", isActive: commands.length > 0 })
    const focusVisible = useFocusVisible()
    const showsFocus = isFocused && focusVisible
    const { focus } = useFocusManager()
    const viewportRef = useRef(null)
    const rowRefs = useRef(new Map())
    const { height } = useBoxMetrics(viewportRef)
    const [hovered, setHovered] = useState(null)
    // The first row in view; Infinity follows the end.
    const [offset, setOffset] = useState(Infinity)
    const maxOffset = Math.max(0, commands.length - height)
    const top = Math.min(offset, maxOffset)
    const index = commands.findIndex((command) => command.id === selected)

    const scrollTo = (next) => setOffset(next >= maxOffset ? Infinity : Math.max(0, next))

    // The one chosen first may be above the end.
    useEffect(() => {
        if (height && index >= 0 && index < top) scrollTo(index)
    }, [height > 0])

    const choose = (next) => {
        if (next < 0 || next >= commands.length) return
        onSelect(commands[next].id)
        if (next < top) scrollTo(next)
        else if (next >= top + height) scrollTo(next - height + 1)
    }

    useInput(
        (_input, key) => {
            if (key.upArrow) choose(index - 1)
            else if (key.downArrow) choose(index + 1)
        },
        { isActive: isFocused },
    )

    const at = (event) => [...rowRefs.current].find(([, node]) => isInside({ current: node }, event))?.[0] ?? null

    useMouse((event) => {
        if (event.type === "move") {
            const id = at(event)
            if (id !== hovered) setHovered(id)
        } else if (event.type === "down" && event.button === "left" && !event.consumed) {
            const id = at(event)
            if (id === null) return
            onSelect(id)
            focus("session-list")
        } else if (isInside(viewportRef, event)) {
            if (event.type === "wheelUp") scrollTo(top - WHEEL_STEP)
            else if (event.type === "wheelDown") scrollTo(top + WHEEL_STEP)
        }
    })

    return (
        <Box width={width} flexShrink={0} flexDirection="column">
            <Box height={1} flexShrink={0} overflow="hidden">
                <Selectable lines={[{ text: "Commands", color: theme.text.primary, bold: true }]} />
            </Box>
            <Rule dashed={showsFocus} />
            <Box ref={viewportRef} flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
                {commands.slice(top, top + height).map((command) => {
                    const isSelected = command.id === selected
                    const background = isSelected
                        ? showsFocus
                            ? palette.brand[900]
                            : palette.ink[600]
                        : hovered === command.id
                          ? theme.bg.overlay
                          : undefined
                    const fresh = command.status === "exited" && Date.now() - command.ended < FRESH_FOR
                    return (
                        <Box
                            key={command.id}
                            ref={(node) => (node ? rowRefs.current.set(command.id, node) : rowRefs.current.delete(command.id))}
                            height={1}
                            flexShrink={0}
                            gap={1}
                            paddingX={1}
                            backgroundColor={background}
                        >
                            <Mark command={command} fresh={fresh} />
                            <Selectable lines={[{ text: clock(command.started), color: theme.text.tertiary }]} flexShrink={0} />
                            <Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
                                <Selectable
                                    lines={[
                                        {
                                            pieces: [
                                                { text: command.args[0], color: theme.text.primary, bold: isSelected },
                                                { text: ` ${summaryOf(command.args)}`, color: theme.text.secondary },
                                            ],
                                        },
                                    ]}
                                />
                            </Box>
                        </Box>
                    )
                })}
            </Box>
        </Box>
    )
}

// The log before any command ran. Its lines are short, since centred text that does not fit is cut
// at both sides, not wrapped.
function NothingRan() {
    return (
        <Box flexDirection="column" flexGrow={1} alignItems="center" justifyContent="center" gap={1}>
            <Selectable align="center" lines={[{ text: "Nothing has run yet", color: theme.text.secondary }]} />
            <Selectable
                align="center"
                lines={[
                    { text: "Each command of uno the TUI runs", color: theme.text.tertiary },
                    { text: "shows here, with its log", color: theme.text.tertiary },
                ]}
            />
        </Box>
    )
}
