import { useEffect, useId, useRef, useState } from "react"
import { Box, Text, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Frame } from "./Frame.jsx"

// The dot of each status of a target (see Runner), and the button it shows: Stop while it runs,
// Start once stopped or exited, and Retry once failed. Stopping shows a word instead.
const STATUS = {
    running: { dot: theme.status.success, action: "stop", label: "Stop" },
    stopping: { dot: theme.status.warning, text: "stopping…", color: theme.text.tertiary },
    stopped: { dot: theme.text.disabled, action: "start", label: "Start" },
    exited: { dot: theme.text.disabled, action: "start", label: "Start" },
    failed: { dot: theme.status.danger, action: "start", label: "Retry" },
}

// The targets that were run, like the list of recent projects (see RecentList): three rows each
// on a raised background, the text in the middle one, with a row of the page between them. The
// selected one, whose log shows, has the brand tint, and the one under the pointer lightens. A
// click on a target selects it, and so do ↑ ↓ with focus (Tab), which dashes the frame.
// The button of the selected target (Stop, Start or Retry) is the next stop of Tab, kept here
// instead of in each button: Ink goes through what takes focus in the order it showed up, so a
// button that shows when a target starts would come last, after the log. With it, Enter or Space
// press it, and a click on any of them presses its own. inert: no focus, keys nor clicks.
export function DeviceList({ targets, selected, onSelect, onStop, onStart, inert = false }) {
    const id = useId()
    const { isFocused } = useFocus({ id, isActive: !inert })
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

    useInput(
        (_input, key) => {
            if (key.upArrow && index > 0) onSelect(targets[index - 1].key)
            else if (key.downArrow && index < targets.length - 1) onSelect(targets[index + 1].key)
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

    return (
        <Frame dashed={showsFocus} flexGrow={1}>
            <Box flexDirection="column" flexGrow={1} gap={1}>
                {targets.length === 0 ? (
                    <Box paddingX={1}>
                        <Text color={theme.text.disabled}>Nothing running</Text>
                    </Box>
                ) : (
                    targets.map((target) => {
                        const status = STATUS[target.status]
                        const isSelected = target.key === selected
                        return (
                            <Box
                                key={target.key}
                                ref={(node) => (node ? rowRefs.current.set(target.key, node) : rowRefs.current.delete(target.key))}
                                flexShrink={0}
                                paddingX={1}
                                paddingY={1}
                                gap={1}
                                backgroundColor={
                                    isSelected ? palette.brand[950] : hovered === target.key ? palette.ink[700] : theme.bg.raised
                                }
                            >
                                <Text color={status.dot}>•</Text>
                                <Box flexGrow={1} flexShrink={1}>
                                    <Text color={theme.text.primary} bold={isSelected} wrap="truncate-end">
                                        {target.label}
                                    </Text>
                                </Box>
                                {status.action ? (
                                    <Button
                                        label={status.label}
                                        variant="tinted"
                                        focusable={false}
                                        focused={isSelected && button.isFocused}
                                        inert={inert}
                                        onPress={() => press(target)}
                                    />
                                ) : (
                                    <Text color={status.color}>{status.text}</Text>
                                )}
                            </Box>
                        )
                    })
                )}
            </Box>
        </Frame>
    )
}
