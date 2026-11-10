import { Fragment, useId, useRef } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"

// The dot and the word of each status of a target (see Runner): running ones show Stop instead.
const STATUS = {
    running: { dot: theme.status.success },
    stopping: { dot: theme.status.warning, text: "stopping…", color: theme.text.tertiary },
    stopped: { dot: theme.text.disabled, text: "stopped", color: theme.text.tertiary },
    exited: { dot: theme.text.disabled, text: "exited", color: theme.text.tertiary },
    failed: { dot: theme.status.danger, text: "failed", color: theme.status.danger },
}

// The targets that were run, one row each, with a line between them: the selected one, whose
// log shows, has the brand tint. A click on a row selects it, and so do ↑ ↓ with focus (Tab).
// inert: it takes no focus, keys nor clicks.
export function DeviceList({ targets, selected, onSelect, onStop, inert = false }) {
    const id = useId()
    const { isFocused } = useFocus({ id, isActive: !inert })
    const { focus } = useFocusManager()
    const listRef = useRef(null)
    const rowRefs = useRef(new Map())
    const { width } = useBoxMetrics(listRef)

    const index = targets.findIndex((target) => target.key === selected)
    useInput(
        (_input, key) => {
            if (key.upArrow && index > 0) onSelect(targets[index - 1].key)
            else if (key.downArrow && index < targets.length - 1) onSelect(targets[index + 1].key)
        },
        { isActive: isFocused && !inert },
    )

    useMouse((event) => {
        if (inert || event.type !== "down" || event.button !== "left") return
        for (const [key, node] of rowRefs.current) {
            if (isInside({ current: node }, event)) {
                onSelect(key)
                focus(id)
            }
        }
    })

    return (
        <Box
            flexDirection="column"
            flexGrow={1}
            borderStyle="single"
            borderColor={isFocused ? theme.brand.ring : theme.border.default}
            borderBackgroundColor={theme.bg.page}
            backgroundColor={theme.bg.raised}
        >
            <Box ref={listRef} flexDirection="column" flexGrow={1}>
                {targets.length === 0 ? (
                    <Box paddingX={1}>
                        <Text color={theme.text.disabled}>Nothing running</Text>
                    </Box>
                ) : (
                    targets.map((target) => {
                        const status = STATUS[target.status]
                        const isSelected = target.key === selected
                        return (
                            <Fragment key={target.key}>
                                <Box
                                    ref={(node) => (node ? rowRefs.current.set(target.key, node) : rowRefs.current.delete(target.key))}
                                    paddingX={1}
                                    gap={1}
                                    backgroundColor={isSelected ? palette.brand[950] : undefined}
                                >
                                    <Text color={status.dot}>•</Text>
                                    <Box flexGrow={1} flexShrink={1}>
                                        <Text color={theme.text.primary} bold={isSelected} wrap="truncate-end">
                                            {target.label}
                                        </Text>
                                    </Box>
                                    {target.status === "running" ? (
                                        <Button label="Stop" variant="tinted" inert={inert} onPress={() => onStop(target.key)} />
                                    ) : (
                                        <Text color={status.color}>{status.text}</Text>
                                    )}
                                </Box>
                                <Text color={theme.border.default}>{"─".repeat(width)}</Text>
                            </Fragment>
                        )
                    })
                )}
            </Box>
        </Box>
    )
}
