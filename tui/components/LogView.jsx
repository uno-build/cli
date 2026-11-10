import { useId, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { boxOf, isInside, useMouse } from "../mouse.js"
import { theme } from "../theme.js"

const WHEEL_STEP = 3

// The colour of each kind of line: what was run, what the app prints, and the notes of the TUI.
// A line of the CLI that starts with ✖, its mark for an error, takes the colour of errors too.
const KIND_COLORS = {
    command: theme.text.tertiary,
    out: theme.text.secondary,
    note: theme.text.tertiary,
    error: theme.status.danger,
}
const colorOf = (line) => (line.kind === "out" && /^\s*✖/.test(line.text) ? theme.status.danger : KIND_COLORS[line.kind])

// The lines of a log, scrolled to the end while new ones arrive, unless the user scrolled up.
// Only the lines in view are drawn, one row each, cut at the edge: a log has thousands of lines,
// and Ink lays out and draws every element it is given on each frame.
// Keyboard, with focus (Tab): ↑ ↓, PgUp PgDn, Home and End.
// Mouse: the wheel over it, and a click or a drag on the scrollbar.
// When there are no lines, `empty` shows instead. inert: it takes no focus, keys nor clicks.
// Give it the key of what it shows, so that another log starts again at its end.
export function LogView({ lines, empty, inert = false }) {
    const id = useId()
    const { isFocused } = useFocus({ id, isActive: !inert })
    const { focus } = useFocusManager()
    const frameRef = useRef(null)
    const viewportRef = useRef(null)
    const scrollbarRef = useRef(null)
    const draggingRef = useRef(false)
    const viewport = useBoxMetrics(viewportRef)

    const height = viewport.height
    const maxOffset = Math.max(0, lines.length - height)
    const [offset, setOffset] = useState(0)
    const [following, setFollowing] = useState(true)
    const y = following ? maxOffset : Math.min(offset, maxOffset)

    const scrollTo = (next) => {
        const clamped = Math.max(0, Math.min(maxOffset, Math.round(next)))
        setOffset(clamped)
        setFollowing(clamped === maxOffset)
    }

    const scrollToPointer = (pointerY) => {
        const bar = boxOf(scrollbarRef)
        if (!bar || bar.height < 2) return
        scrollTo(Math.max(0, Math.min(1, (pointerY - bar.y) / (bar.height - 1))) * maxOffset)
    }

    useInput(
        (_input, key) => {
            const page = Math.max(1, height - 1)
            if (key.upArrow) scrollTo(y - 1)
            else if (key.downArrow) scrollTo(y + 1)
            else if (key.pageUp) scrollTo(y - page)
            else if (key.pageDown) scrollTo(y + page)
            else if (key.home) scrollTo(0)
            else if (key.end) scrollTo(maxOffset)
        },
        { isActive: isFocused && !inert },
    )

    useMouse((event) => {
        if (inert) return
        if (event.type === "up") {
            draggingRef.current = false
            return
        }
        if (event.type === "drag" && draggingRef.current) return scrollToPointer(event.y)
        if (!isInside(frameRef, event)) return

        if (event.type === "wheelUp") scrollTo(y - WHEEL_STEP)
        else if (event.type === "wheelDown") scrollTo(y + WHEEL_STEP)
        else if (event.type === "down" && event.button === "left") {
            focus(id)
            if (maxOffset > 0 && isInside(scrollbarRef, event)) {
                draggingRef.current = true
                scrollToPointer(event.y)
            }
        }
    })

    return (
        <Box ref={frameRef} flexGrow={1} flexDirection="row">
            <Box ref={viewportRef} flexGrow={1} flexDirection="column" overflow="hidden" paddingLeft={1}>
                {lines.length === 0
                    ? empty
                    : lines.slice(y, y + height).map((line, i) => (
                          <Text key={y + i} color={colorOf(line)} wrap="truncate-end">
                              {line.text || " "}
                          </Text>
                      ))}
            </Box>
            <Box ref={scrollbarRef} width={1} flexDirection="column">
                <Scrollbar height={height} offset={y} total={lines.length} active={isFocused} />
            </Box>
        </Box>
    )
}

function Scrollbar({ height, offset, total, active }) {
    if (!height || total <= height) return null

    const thumbSize = Math.max(1, Math.round((height * height) / total))
    const thumbStart = Math.round((offset / (total - height)) * (height - thumbSize))
    // The thumb is a cell painted with its background, not a glyph: heavy lines such as ┃ are
    // missing from fonts like Monaco, which the terminal then takes from a font that does not line up.
    return Array.from({ length: height }, (_, i) =>
        i >= thumbStart && i < thumbStart + thumbSize ? (
            <Text key={i} backgroundColor={active ? theme.brand.ring : theme.text.tertiary}>
                {" "}
            </Text>
        ) : (
            <Text key={i} color={theme.border.strong}>
                │
            </Text>
        ),
    )
}
