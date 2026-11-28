import { useEffect, useId, useRef, useState } from "react"
import { Box, Text, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { durationText } from "../events.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"

// Each status of a target (see Runner): the colour of its dot, the word for it and its colour,
// and the action it shows: stop while it runs, start once stopped or exited, and retry once
// failed. Stopping has none. spin: a spinner in place of the dot, while it runs.
export const STATUS = {
    running: { dot: theme.highlight, spin: true, word: "Running", color: theme.highlight, action: "stop", label: "Stop" },
    stopping: { dot: theme.highlight, word: "Stopping…", color: theme.highlight },
    stopped: { dot: theme.text.disabled, word: "Stopped", color: theme.text.tertiary, action: "start", label: "Start" },
    exited: { dot: theme.text.disabled, word: "Exited", color: theme.text.tertiary, action: "start", label: "Start" },
    failed: { dot: theme.status.danger, word: "Failed", color: theme.status.danger, action: "start", label: "Retry" },
}

// The same for a build, which ends on its own: building, then built or failed, with how long it
// took, and cancelled when it was stopped. Each build is one of its own, not run again: its only
// action is cancel, while it builds.
const ENDED = { action: undefined, label: undefined }
export const BUILD_STATUS = {
    running: { ...STATUS.running, word: "Building…", label: "Cancel" },
    stopping: { ...STATUS.stopping, word: "Cancelling…" },
    stopped: { ...STATUS.stopped, ...ENDED, word: "Cancelled" },
    exited: { ...STATUS.exited, ...ENDED, dot: theme.status.success, word: "Built", color: theme.status.success, timed: true },
    failed: { ...STATUS.failed, ...ENDED, timed: true },
}

// The targets that were run, like the conversations of pine: two rows each, with a row between
// them. The first has the dot of its status, its name, and its action on the right (stop, start
// or retry, see STATUS); the second, its kind and its status, in grey. The selected one, whose log
// shows, has a raised background, which takes the brand tint while the list has the focus
// (Tab) and a key was pressed (see focus.js), and the one under the pointer lightens. A click on a
// target selects it, and so do ↑ ↓ with focus, which go round, from the first to the last and from
// the last to the first. With no targets there is nothing to show, and it takes no focus.
// The action of the selected target is the next stop of Tab, kept here instead of in each button:
// Ink goes through what takes focus in the order it showed up, so a button that shows when a
// target starts would come last, after the log. With it, Enter or Space press it, and a click on
// any of them presses its own. inert: no focus, keys nor clicks.
// statuses: STATUS, or BUILD_STATUS for builds, which also say how long they took once they end.
// The detail of a target with a capital, like the device kind of uno devices: simulator → Simulator.
const capitalized = (text = "") => text.charAt(0).toUpperCase() + text.slice(1)

// The dots of a braille cell that go round, in place of the dot of what runs. Menlo has these
// glyphs; Monaco does not, and takes them from a fallback font.
// Every spinner turns with one clock, together, so that they all take one frame, not one each.
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const spinners = new Set()
let spinnerFrame = 0
let spinnerTimer = null
export function Spinner({ color }) {
    const [frame, setFrame] = useState(spinnerFrame)
    useEffect(() => {
        spinners.add(setFrame)
        spinnerTimer ??= setInterval(() => {
            spinnerFrame = (spinnerFrame + 1) % SPINNER.length
            for (const set of spinners) set(spinnerFrame)
        }, 80)
        return () => {
            spinners.delete(setFrame)
            if (spinners.size === 0) {
                clearInterval(spinnerTimer)
                spinnerTimer = null
            }
        }
    }, [])
    return <Text color={color}>{SPINNER[frame]}</Text>
}

export function DeviceList({ targets, selected, onSelect, onStop, onStart, statuses = STATUS, inert = false }) {
    const STATUS = statuses
    const id = useId()
    const { isFocused } = useFocus({ id, isActive: !inert && targets.length > 0 })
    const index = targets.findIndex((target) => target.key === selected)
    const action = STATUS[targets[index]?.status]?.action
    const button = useFocus({ id: `${id}:action`, isActive: !inert && Boolean(action) })
    const focusVisible = useFocusVisible()
    const showsFocus = isFocused && focusVisible
    const { focus } = useFocusManager()
    const rowRefs = useRef(new Map())
    const [hovered, setHovered] = useState(null)

    // A target whose button goes away, like while it stops, leaves its focus to the list.
    useEffect(() => {
        if (!action && button.isFocused) focus(id)
    }, [action])

    const press = (target) => (STATUS[target.status].action === "stop" ? onStop : onStart)(target.key)

    // The target `by` rows from the selected one, going round. There is always one selected while
    // there are targets: the last one run, if none was chosen (see ProjectScreen).
    const around = (by) => targets[(index + by + targets.length) % targets.length].key

    useInput(
        (_input, key) => {
            if (key.upArrow) onSelect(around(-1))
            else if (key.downArrow) onSelect(around(1))
        },
        { isActive: isFocused && !inert },
    )

    useInput(
        (input, key) => {
            if (key.return || input === " ") press(targets[index])
        },
        { isActive: button.isFocused && !inert && Boolean(action) },
    )

    const at = (event) => [...rowRefs.current].find(([, node]) => isInside({ current: node }, event))?.[0] ?? null

    useMouse((event) => {
        if (inert) {
            if (hovered) setHovered(null)
            return
        }
        if (event.type === "move") {
            const key = at(event)
            if (key !== hovered) setHovered(key)
        } else if (event.type === "down" && event.button === "left") {
            const key = at(event)
            if (key === null) return
            onSelect(key)
            focus(id)
        }
    })

    if (targets.length === 0) return null
    return (
        <Box flexDirection="column" flexShrink={0} gap={1}>
            {targets.map((target) => {
                const status = STATUS[target.status]
                const isSelected = target.key === selected
                const background = isSelected
                    ? showsFocus
                        ? palette.brand[950]
                        : theme.bg.overlay
                    : hovered === target.key
                      ? theme.bg.raised
                      : undefined
                return (
                    <Box
                        key={target.key}
                        ref={(node) => (node ? rowRefs.current.set(target.key, node) : rowRefs.current.delete(target.key))}
                        flexDirection="column"
                        flexShrink={0}
                        backgroundColor={background}
                    >
                        <Box gap={1} paddingRight={1}>
                            {status.spin ? <Spinner color={status.dot} /> : <Text color={status.dot}>•</Text>}
                            <Box flexGrow={1} flexShrink={1}>
                                <Text color={theme.text.primary} bold={isSelected} wrap="truncate-end">
                                    {target.label}
                                </Text>
                            </Box>
                            {status.action && (
                                <Button
                                    label={status.label}
                                    variant="tinted"
                                    focusable={false}
                                    focused={isSelected && button.isFocused}
                                    inert={inert}
                                    onPress={() => press(target)}
                                />
                            )}
                        </Box>
                        <Box paddingLeft={2}>
                            <Text color={theme.text.tertiary} wrap="truncate-end">
                                {capitalized(target.detail)} · {status.word}
                                {status.timed && target.ended ? ` in ${durationText(target.ended - target.started)}` : ""}
                            </Text>
                        </Box>
                    </Box>
                )
            })}
        </Box>
    )
}
