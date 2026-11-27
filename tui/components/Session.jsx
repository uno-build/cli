// The commands of uno the TUI runs, under everything (see session.js): the bar at the bottom says
// which one goes on, and a click on it opens the panel over the screen, with every command of the
// session on the left and the log of the one chosen on the right.
import { useEffect, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { durationText, timeText } from "../events.js"
import { useFocusVisible } from "../focus.js"
import { boxOf, isInside, useMouse } from "../mouse.js"
import { summaryOf, useChanges, useSession } from "../session.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Spinner } from "./DeviceList.jsx"
import { LogView } from "./LogView.jsx"
import { Rule, VerticalRule } from "./Rule.jsx"

// The rows of the bar: a line, and the command.
export const BAR_ROWS = 2
// How long a command that ended well keeps its colour in the bar, before it goes grey.
const FRESH_FOR = 4000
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

// What goes before a command: while it runs, an orange dot, or a spinner with spin, which only the
// bar has; ✔ once it ended well, in green while fresh, ✖ when it failed, and a grey dot once
// stopped, like the marks of the steps in a log.
function Mark({ command, fresh = false, spin = false }) {
    if (command.running) return spin ? <Spinner color={theme.highlight} /> : <Text color={theme.highlight}>•</Text>
    if (command.status === "exited") return <Text color={fresh ? theme.status.success : theme.text.tertiary}>✔</Text>
    if (command.status === "failed") return <Text color={theme.status.danger}>✖</Text>
    return <Text color={theme.text.disabled}>•</Text>
}

// The bar at the bottom of the TUI, under a line: the command that goes on, as it was run (see
// shownCommand), with its mark, cut at the end where it does not fit, and on the right how many
// others run, how long it has run or how it ended, and Logs, which opens the panel, or Close, which
// closes it, once open. A click anywhere on it opens or closes it, and so do Enter and Space with
// the focus, which it takes with Tab, underlining Logs once a key is pressed (see focus.js).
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

    const fresh = shown?.status === "exited" && Date.now() - shown.ended < FRESH_FOR
    // It counts every second while the command runs, and goes grey once it is no longer fresh.
    useEffect(() => {
        const rerender = () => setTick((tick) => tick + 1)
        if (shown?.running) {
            const timer = setInterval(rerender, 1000)
            return () => clearInterval(timer)
        }
        if (fresh) {
            const timer = setTimeout(rerender, FRESH_FOR - (Date.now() - shown.ended))
            return () => clearTimeout(timer)
        }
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
    const textColor = !shown ? theme.text.disabled : shown.running ? theme.text.primary : fresh || shown.status === "failed" ? theme.text.secondary : theme.text.tertiary
    return (
        <Box flexDirection="column" flexShrink={0}>
            <Rule marginX={1} />
            <Box ref={ref} height={1} paddingX={2} gap={2} justifyContent="space-between">
                <Box flexGrow={1} flexShrink={1} flexBasis={0} gap={1} overflow="hidden">
                    {shown && <Mark command={shown} fresh={fresh} spin />}
                    <Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
                        <Text color={textColor} wrap="truncate-end">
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
                        {open ? "Close" : "Logs"}
                    </Text>
                </Box>
            </Box>
        </Box>
    )
}

// The panel of the session, over the screen and over the bar, which closes it: every command run,
// on the left, and the log of the one chosen on the right, which is that of the bar when it
// opens, with how it went and when it started over its log, and Stop while it runs, which stops it
// like Ctrl+C, also when it is a target of the screen, which then says it stopped. Esc closes it,
// and so does a click on the screen above it.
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
            backgroundColor={theme.bg.page}
        >
            <Rule marginX={1} />
            <Box flexGrow={1} flexBasis={0} flexDirection="row" paddingX={2} paddingY={1} overflow="hidden">
                <CommandList commands={commands} selected={current?.id} onSelect={setSelected} width={listWidth} />
                <VerticalRule marginX={2} />
                <LogView
                    id="session-log"
                    source={current?.id}
                    title={current ? current.text : "Log"}
                    right={
                        current && (
                            <Box gap={2}>
                                <Text color={status.color}>
                                    {current.status === "running" ? "Running" : status.text}
                                    <Text color={theme.text.tertiary}> · {clock(current.started)}</Text>
                                </Text>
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
// one has a raised background, which takes the brand tint while the list has the focus and a key
// was pressed (see focus.js), and the one under the pointer lightens. A click chooses one, and so
// do ↑ ↓ with the focus. The wheel scrolls it; it follows the end unless scrolled up.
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
        } else if (event.type === "down" && event.button === "left") {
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
            <Box height={1} flexShrink={0} gap={1} overflow="hidden">
                <Text color={theme.text.primary} bold>
                    Commands
                </Text>
                <Text color={theme.text.tertiary} wrap="truncate-end">
                    · this session
                </Text>
            </Box>
            <Rule dashed={showsFocus} />
            <Box ref={viewportRef} flexGrow={1} flexBasis={0} flexDirection="column" overflow="hidden">
                {commands.slice(top, top + height).map((command) => {
                    const isSelected = command.id === selected
                    const background = isSelected
                        ? showsFocus
                            ? palette.brand[950]
                            : theme.bg.overlay
                        : hovered === command.id
                          ? theme.bg.raised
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
                            <Text color={theme.text.tertiary}>{clock(command.started)}</Text>
                            <Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
                                <Text wrap="truncate-end">
                                    <Text color={theme.text.primary} bold={isSelected}>
                                        {command.args[0]}
                                    </Text>
                                    <Text color={theme.text.secondary}> {summaryOf(command.args)}</Text>
                                </Text>
                            </Box>
                        </Box>
                    )
                })}
            </Box>
        </Box>
    )
}

// The log before any command ran.
function NothingRan() {
    return (
        <Box flexDirection="column" flexGrow={1} alignItems="center" justifyContent="center" gap={1}>
            <Text color={theme.text.secondary}>Nothing has run yet</Text>
            <Text color={theme.text.tertiary}>Each command of uno the TUI runs shows here, with its log</Text>
        </Box>
    )
}
