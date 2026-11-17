import { useEffect, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { copyToClipboard } from "../clipboard.js"
import { useFocusVisible } from "../focus.js"
import { boxOf, isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { Rule } from "./Rule.jsx"

const WHEEL_STEP = 3
const SELECTION = palette.brand[800]

// The colour of each kind of line, for its pieces without one of their own (see events.js): what
// was run, what the command prints, its notes, warnings, what went well and errors.
const KIND_COLORS = {
    command: theme.text.tertiary,
    out: theme.text.secondary,
    note: theme.text.tertiary,
    warn: theme.status.warning,
    success: theme.status.success,
    error: theme.status.danger,
}

// The lines of a log, in their colours (see events.js), under a row with its `title`, in white,
// its `note` after it, in grey, and `right` on the right, and a line, like the panes of pine.
// They scroll to the end while new ones arrive, unless the user scrolled up. Only the lines in
// view are drawn, one row each, cut at the edge: a log has thousands of lines, and Ink lays out
// and draws every element it is given on each frame.
// It takes the focus, with Tab or a click, which dashes the line under the title once a key is
// pressed (see focus.js): with it, ↑ ↓ scroll a line at a time, and Home and End go to the start
// and the end.
// Mouse: the wheel over it, a click or a drag on the scrollbar, and a drag over the lines, which
// selects them and copies them when the button is released: the terminal cannot select while
// the TUI takes the mouse. Esc or a click lets the selection go.
// When there are no lines, `empty` shows instead. inert: it takes no focus, keys nor clicks.
// source: what it shows, like the key of a target; another one starts again at its end.
// onFocusChange: called with whether it has the focus, for the hints of the screen.
export function LogView({ lines, empty, title, note, right, source, inert = false, onFocusChange, ...box }) {
    const { isFocused } = useFocus({ id: "logs", isActive: !inert })
    const focusVisible = useFocusVisible()
    const { focus } = useFocusManager()
    useEffect(() => onFocusChange?.(isFocused), [isFocused])
    const bodyRef = useRef(null)
    const viewportRef = useRef(null)
    const scrollbarRef = useRef(null)
    const draggingRef = useRef(false)
    const selectingRef = useRef(false)
    const [dragging, setDragging] = useState(false)
    // Kept in a ref too: the release of the button may come before the last drag is drawn.
    const [selection, setSelectionState] = useState(null)
    const selectionRef = useRef(null)
    const setSelection = (next) => {
        selectionRef.current = next
        setSelectionState(next)
    }
    const [copied, setCopied] = useState(null)
    const viewport = useBoxMetrics(viewportRef)

    const height = viewport.height
    const maxOffset = Math.max(0, lines.length - height)
    const [offset, setOffset] = useState(0)
    const [following, setFollowing] = useState(true)
    const y = following ? maxOffset : Math.min(offset, maxOffset)

    useEffect(() => {
        setFollowing(true)
        setOffset(0)
        setSelection(null)
    }, [source])

    // "Copied" shows in the place of the note for a moment.
    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(null), 2000)
        return () => clearTimeout(timer)
    }, [copied])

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

    // The line and the column of the text under the pointer. Above or below the lines, the drag
    // scrolls a line, so that a selection can go past what is in view.
    const textAt = (event) => {
        const box = boxOf(viewportRef)
        const row = event.y - box.y
        let top = y
        if (row < 0 && y > 0) top = y - 1
        else if (row >= height && y < maxOffset) top = y + 1
        if (top !== y) scrollTo(top)
        const line = Math.max(0, Math.min(lines.length - 1, top + Math.max(0, Math.min(height - 1, row))))
        return { line, column: Math.max(0, event.x - box.x) }
    }

    useInput(
        (_input, key) => {
            if (key.escape) setSelection(null)
            else if (key.upArrow) scrollTo(y - 1)
            else if (key.downArrow) scrollTo(y + 1)
            else if (key.home) scrollTo(0)
            else if (key.end) scrollTo(maxOffset)
        },
        { isActive: isFocused && !inert },
    )

    useMouse((event) => {
        if (inert) return
        if (event.type === "up") {
            draggingRef.current = false
            setDragging(false)
            if (selectingRef.current) {
                selectingRef.current = false
                const text = selectionRef.current && selectedText(lines, selectionRef.current)
                if (text) {
                    copyToClipboard(text)
                    const count = text.split("\n").length
                    setCopied(`Copied ${count} line${count === 1 ? "" : "s"}`)
                } else setSelection(null)
            }
            return
        }
        if (event.type === "drag") {
            if (draggingRef.current) scrollToPointer(event.y)
            else if (selectingRef.current && selectionRef.current) setSelection({ ...selectionRef.current, head: textAt(event) })
            return
        }
        if (event.type === "down" && event.button === "left") {
            setSelection(null)
            if (!isInside(bodyRef, event)) return
            focus("logs")
            if (maxOffset > 0 && isInside(scrollbarRef, event)) {
                draggingRef.current = true
                setDragging(true)
                scrollToPointer(event.y)
            } else if (lines.length > 0 && isInside(viewportRef, event)) {
                const at = textAt(event)
                selectingRef.current = true
                setSelection({ anchor: at, head: at })
            }
            return
        }
        if (!isInside(bodyRef, event)) return
        if (event.type === "wheelUp") scrollTo(y - WHEEL_STEP)
        else if (event.type === "wheelDown") scrollTo(y + WHEEL_STEP)
    })

    const shownRight = copied ?? right
    return (
        <Box flexDirection="column" {...box}>
            <Box height={1} flexShrink={0} justifyContent="space-between" gap={2}>
                <Box flexShrink={1} overflow="hidden">
                    <Text wrap="truncate-end">
                        <Text color={theme.text.primary} bold>
                            {title}
                        </Text>
                        {note && <Text color={theme.text.tertiary}> · {note}</Text>}
                    </Text>
                </Box>
                {shownRight && (
                    <Box flexShrink={0}>
                        <Text color={copied ? theme.status.success : theme.text.tertiary}>{shownRight}</Text>
                    </Box>
                )}
            </Box>
            <Rule dashed={isFocused && focusVisible} />
            <Box ref={bodyRef} flexGrow={1} flexBasis={0} flexDirection="row" overflow="hidden">
                <Box ref={viewportRef} flexGrow={1} flexDirection="column" overflow="hidden">
                    {lines.length === 0
                        ? empty
                        : lines
                              .slice(y, y + height)
                              .map((line, i) => <LogLine key={y + i} line={line} range={rangeOf(selection, y + i)} />)}
                </Box>
                <Box ref={scrollbarRef} width={1} flexDirection="column">
                    <Scrollbar height={height} offset={y} total={lines.length} active={dragging} />
                </Box>
            </Box>
        </Box>
    )
}

// The selection from its first point to its last, whichever way it was dragged.
function ordered({ anchor, head }) {
    const forward = anchor.line < head.line || (anchor.line === head.line && anchor.column <= head.column)
    return forward ? [anchor, head] : [head, anchor]
}

// The columns of a line that the selection covers, [start, end), or null. A selection that has
// not moved from where it started covers nothing.
function rangeOf(selection, index) {
    if (!selection) return null
    const [start, end] = ordered(selection)
    if (start.line === end.line && start.column === end.column) return null
    if (index < start.line || index > end.line) return null
    return [index === start.line ? start.column : 0, index === end.line ? end.column + 1 : Infinity]
}

// The text the selection covers, without colours, a line each, without the spaces at their ends.
function selectedText(lines, selection) {
    const [start, end] = ordered(selection)
    if (start.line === end.line && start.column === end.column) return ""
    const parts = []
    for (let index = start.line; index <= end.line; index++) {
        const [from, to] = rangeOf(selection, index)
        parts.push(lines[index].plain.slice(from, to === Infinity ? undefined : to).trimEnd())
    }
    return parts.join("\n")
}

// A line in its colours, with the part in the selection, if any, on the colour of the selection.
function LogLine({ line, range }) {
    const base = KIND_COLORS[line.kind]
    const pieces = range ? split(line.pieces, range) : line.pieces
    if (pieces.length === 0) return <Text backgroundColor={range ? SELECTION : undefined}> </Text>
    return (
        <Text wrap="truncate-end">
            {pieces.map((piece, i) => (
                <Text
                    key={i}
                    color={piece.selected ? theme.text.primary : (piece.fg ?? base)}
                    backgroundColor={piece.selected ? SELECTION : undefined}
                    bold={piece.bold}
                >
                    {piece.text}
                </Text>
            ))}
        </Text>
    )
}

// The pieces of a line cut where the selection starts and ends, those inside it marked selected.
function split(pieces, [start, end]) {
    const result = []
    let at = 0
    for (const piece of pieces) {
        const from = at
        const to = at + piece.text.length
        at = to
        const cuts = [from, Math.min(Math.max(start, from), to), Math.min(Math.max(end, from), to), to]
        for (let i = 0; i < 3; i++) {
            const text = piece.text.slice(cuts[i] - from, cuts[i + 1] - from)
            if (text) result.push({ ...piece, text, selected: i === 1 })
        }
    }
    return result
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
