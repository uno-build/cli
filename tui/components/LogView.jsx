import { useEffect, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useInput } from "ink"
import { boxOf, isInside, useMouse } from "../mouse.js"
import { theme } from "../theme.js"
import { Frame } from "./Frame.jsx"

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

// The lines of a log in a Frame with `title` and `right`, scrolled to the end while new ones
// arrive, unless the user scrolled up. Only the lines in view are drawn, one row each, cut at the
// edge: a log has thousands of lines, and Ink lays out and draws every element it is given on
// each frame.
// It takes no focus: there is nothing to do in a log but read it, so it is no stop of Tab, and
// it scrolls whatever has the focus: PgUp PgDn, Home and End, which nothing else of the TUI uses,
// and Shift+↑ ↓ a line at a time. ↑ ↓ alone are left to what has the focus, like the devices.
// Mouse: the wheel over it, and a click or a drag on the scrollbar, which lightens while dragged.
// When there are no lines, `empty` shows instead. inert: it takes no keys nor clicks.
// source: what it shows, like the key of a target; another one starts again at its end.
export function LogView({ lines, empty, title, right, source, inert = false, ...box }) {
    const frameRef = useRef(null)
    const viewportRef = useRef(null)
    const scrollbarRef = useRef(null)
    const draggingRef = useRef(false)
    const [dragging, setDragging] = useState(false)
    const viewport = useBoxMetrics(viewportRef)

    const height = viewport.height
    const maxOffset = Math.max(0, lines.length - height)
    const [offset, setOffset] = useState(0)
    const [following, setFollowing] = useState(true)
    const y = following ? maxOffset : Math.min(offset, maxOffset)

    useEffect(() => {
        setFollowing(true)
        setOffset(0)
    }, [source])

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
            if (key.shift && key.upArrow) scrollTo(y - 1)
            else if (key.shift && key.downArrow) scrollTo(y + 1)
            else if (key.pageUp) scrollTo(y - page)
            else if (key.pageDown) scrollTo(y + page)
            else if (key.home) scrollTo(0)
            else if (key.end) scrollTo(maxOffset)
        },
        { isActive: !inert },
    )

    useMouse((event) => {
        if (inert) return
        if (event.type === "up") {
            draggingRef.current = false
            setDragging(false)
            return
        }
        if (event.type === "drag" && draggingRef.current) return scrollToPointer(event.y)
        if (!isInside(frameRef, event)) return

        if (event.type === "wheelUp") scrollTo(y - WHEEL_STEP)
        else if (event.type === "wheelDown") scrollTo(y + WHEEL_STEP)
        else if (event.type === "down" && event.button === "left") {
            if (maxOffset > 0 && isInside(scrollbarRef, event)) {
                draggingRef.current = true
                setDragging(true)
                scrollToPointer(event.y)
            }
        }
    })

    return (
        <Frame title={title} right={right} backgroundColor={theme.bg.inset} {...box}>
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
                    <Scrollbar height={height} offset={y} total={lines.length} active={dragging} />
                </Box>
            </Box>
        </Frame>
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
            <Text key={i} backgroundColor={active ? theme.text.secondary : theme.text.tertiary}>
                {" "}
            </Text>
        ) : (
            <Text key={i} color={theme.border.strong}>
                │
            </Text>
        ),
    )
}
