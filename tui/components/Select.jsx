import { useRef, useState } from "react"
import { Box, Text, useInput } from "ink"
import { boxOf, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"

// One of a list of options, { value, label, hint }, as the options of ARGS (see lib/args.js): the one
// under the cursor has › and the brand tint, and every one its hint after it, in grey.
// Keys: ↑ ↓ (or k j), which go round, from the first to the last and from the last to the first,
// PgUp PgDn, Home End, and Enter chooses. Mouse: hovering moves the cursor, the wheel too, which
// stops at the ends, and a click chooses. A long list shows `rows` at a time, with a scrollbar.
// It takes the keys while it is shown: it is meant for a dialog, which covers everything else.
export function Select({ options, initial, onChoose, rows = 8 }) {
    const [cursor, setCursor] = useState(() => Math.max(0, options.findIndex((option) => option.value === initial)))
    const listRef = useRef(null)
    const pressedRef = useRef(-1)
    const startRef = useRef(0)

    // The window of options in view follows the cursor.
    const visible = Math.min(rows, options.length)
    let start = startRef.current
    if (cursor < start) start = cursor
    if (cursor >= start + visible) start = cursor - visible + 1
    start = Math.max(0, Math.min(start, options.length - visible))
    startRef.current = start

    const moveTo = (index) => setCursor(Math.max(0, Math.min(options.length - 1, index)))
    const moveRound = (index) => setCursor((index + options.length) % options.length)

    useInput((input, key) => {
        if (key.upArrow || input === "k") moveRound(cursor - 1)
        else if (key.downArrow || input === "j") moveRound(cursor + 1)
        else if (key.pageUp) moveTo(cursor - visible)
        else if (key.pageDown) moveTo(cursor + visible)
        else if (key.home) moveTo(0)
        else if (key.end) moveTo(options.length - 1)
        else if (key.return) onChoose(options[cursor].value)
    })

    useMouse((event) => {
        const box = boxOf(listRef)
        if (!box) return
        const inside = event.x >= box.x && event.x < box.x + box.width && event.y >= box.y && event.y < box.y + box.height
        const index = inside ? start + (event.y - box.y) : -1

        if (event.type === "up") {
            if (index >= 0 && index === pressedRef.current) onChoose(options[index].value)
            pressedRef.current = -1
        }
        if (!inside) return
        if (event.type === "move") moveTo(index)
        else if (event.type === "wheelUp") moveTo(cursor - 1)
        else if (event.type === "wheelDown") moveTo(cursor + 1)
        else if (event.type === "down" && event.button === "left") {
            pressedRef.current = index
            moveTo(index)
        }
    })

    return (
        <Box flexDirection="row" flexGrow={1}>
            <Box ref={listRef} flexDirection="column" flexGrow={1}>
                {options.slice(start, start + visible).map((option, i) => {
                    const active = start + i === cursor
                    return (
                        <Box key={option.value} backgroundColor={active ? palette.brand[950] : undefined}>
                            <Text wrap="truncate-end">
                                <Text color={theme.brand.text}>{active ? "› " : "  "}</Text>
                                <Text color={active ? theme.text.primary : theme.text.secondary} bold={active}>
                                    {option.label ?? option.value}
                                </Text>
                                {option.hint && <Text color={theme.text.tertiary}> {option.hint}</Text>}
                            </Text>
                        </Box>
                    )
                })}
            </Box>
            {options.length > visible && <Scrollbar height={visible} start={start} total={options.length} />}
        </Box>
    )
}

function Scrollbar({ height, start, total }) {
    const thumbSize = Math.max(1, Math.round((height * height) / total))
    const thumbStart = Math.round((start / (total - height)) * (height - thumbSize))
    return (
        <Box width={1} flexDirection="column">
            {Array.from({ length: height }, (_, i) =>
                i >= thumbStart && i < thumbStart + thumbSize ? (
                    <Text key={i} backgroundColor={theme.text.tertiary}>
                        {" "}
                    </Text>
                ) : (
                    <Text key={i} color={theme.border.strong}>
                        │
                    </Text>
                ),
            )}
        </Box>
    )
}
