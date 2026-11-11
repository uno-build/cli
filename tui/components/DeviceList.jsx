import { useId, useRef, useState } from "react"
import { Box, Text, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Frame } from "./Frame.jsx"

// The dot and the word of each status of a target (see Runner): running ones show Stop instead.
const STATUS = {
    running: { dot: theme.status.success },
    stopping: { dot: theme.status.warning, text: "stopping…", color: theme.text.tertiary },
    stopped: { dot: theme.text.disabled, text: "stopped", color: theme.text.tertiary },
    exited: { dot: theme.text.disabled, text: "exited", color: theme.text.tertiary },
    failed: { dot: theme.status.danger, text: "failed", color: theme.status.danger },
}

// The targets that were run, like the list of recent projects (see RecentList): three rows each
// on a raised background, the text in the middle one, with a row of the page between them. The
// selected one, whose log shows, has the brand tint, and the one under the pointer lightens. A
// click on a target selects it, and so do ↑ ↓ with focus (Tab), which dashes the frame. Stop takes
// clicks only: a row has no room to show the focus of a button, and the s key of the TUI stops the
// selected target. inert: no focus, keys nor clicks.
export function DeviceList({ targets, selected, onSelect, onStop, inert = false }) {
    const id = useId()
    const { isFocused } = useFocus({ id, isActive: !inert })
    const focusVisible = useFocusVisible()
    const showsFocus = isFocused && focusVisible
    const { focus } = useFocusManager()
    const rowRefs = useRef(new Map())
    const [hovered, setHovered] = useState(null)

    const index = targets.findIndex((target) => target.key === selected)
    useInput(
        (_input, key) => {
            // Shift+↑ ↓ scroll the log instead.
            if (key.shift) return
            if (key.upArrow && index > 0) onSelect(targets[index - 1].key)
            else if (key.downArrow && index < targets.length - 1) onSelect(targets[index + 1].key)
        },
        { isActive: isFocused && !inert },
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
                                {target.status === "running" ? (
                                    <Button
                                        label="Stop"
                                        variant="tinted"
                                        focusable={false}
                                        inert={inert}
                                        onPress={() => onStop(target.key)}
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
