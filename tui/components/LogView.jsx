import { useEffect, useId, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { openBrowser } from "../../lib/browser.js"
import { copyToClipboard, holdSelection } from "../clipboard.js"
import { useFocusVisible } from "../focus.js"
import { boxOf, isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { Rule } from "./Rule.jsx"
import { Selectable, SelectionGroup } from "./Selectable.jsx"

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
// its `version` after it, in grey and not bold, like the system of a device, its `note` after it, in grey, and `right` on the right, a text in grey or an element, like a
// button, and a line, like the panes of pine.
// They scroll to the end while new ones arrive, unless the user scrolled up. A line longer than
// the width goes on in the rows under it, broken at a space where there is one. Only the rows in
// view are drawn: a log has thousands of lines, and Ink lays out and draws every element it is
// given on each frame.
// It takes the focus, with Tab or a click, which dashes the line under the title once a key is
// pressed (see focus.js): with it, ↑ ↓ scroll a line at a time.
// Mouse: the wheel over it, a click or a drag on the scrollbar, and a drag over the lines, which
// selects them, as the rest of the screen is selected (see Selectable): the terminal cannot select
// while the TUI takes the mouse. A click on the selection copies it and lets it go, which the bar at
// the bottom says, as it says meanwhile how to copy it (see clipboard.js). Esc, a click anywhere
// else, or a dialog over it let it go.
// Its title, its note and `right` when it is a text are selected as the rest of the screen, and so is
// what `empty` says, apart from what is next to it (see SelectionGroup).
// A piece with href is a link, underlined in the blue of the links of the web (see the url Button),
// which lightens to mist under the pointer: a click on it, released over it, opens it in the
// browser; a drag from it selects, as from the rest of the line.
// When there are no lines, `empty` shows instead. inert: it takes no focus, keys nor clicks.
// source: what it shows, like the key of a target; another one starts again at its end.
// id: to give it the focus from outside, and to tell it from another log on screen.
export function LogView({ id = "logs", lines, empty, title, version, note, right, source, inert = false, ...box }) {
    const { isFocused } = useFocus({ id, isActive: !inert })
    const focusVisible = useFocusVisible()
    const { focus } = useFocusManager()
    const bodyRef = useRef(null)
    const viewportRef = useRef(null)
    const scrollbarRef = useRef(null)
    const draggingRef = useRef(false)
    const selectingRef = useRef(false)
    const [dragging, setDragging] = useState(false)
    // Kept in a ref too: the release of the button may come before the last drag is drawn.
    const [selection, setSelectionState] = useState(null)
    const selectionRef = useRef(null)
    const holder = `log:${useId()}`
    const setSelection = (next) => {
        selectionRef.current = next
        setSelectionState(next)
        holdSelection(holder, Boolean(next))
    }
    // Where the drag over the lines started, whether it moved, and whether it started on the
    // selection, which a click copies.
    const anchorRef = useRef(null)
    const movedRef = useRef(false)
    const copyingRef = useRef(false)
    // The link the button went down on, and the one under the pointer, each { line, href }.
    const pressedLinkRef = useRef(null)
    const [hoveredLink, setHoveredLink] = useState(null)
    const viewport = useBoxMetrics(viewportRef)

    const height = viewport.height
    const rows = useRows(lines, viewport.width)
    const maxOffset = Math.max(0, rows.length - height)
    const [offset, setOffset] = useState(0)
    const [following, setFollowing] = useState(true)
    const y = following ? maxOffset : Math.min(offset, maxOffset)

    useEffect(() => {
        setFollowing(true)
        setOffset(0)
        setSelection(null)
    }, [source])

    useEffect(() => {
        if (inert) {
            setSelection(null)
            setHoveredLink(null)
        }
    }, [inert])

    useEffect(() => () => holdSelection(holder, false), [])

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
        const at = rows[Math.max(0, Math.min(rows.length - 1, top + Math.max(0, Math.min(height - 1, row))))]
        return { line: at.line, column: at.from + Math.max(0, Math.min(at.to - at.from, event.x - box.x)) }
    }

    // The link under the pointer, { line, href }, or null: only on the text of a piece with href,
    // not past the end of its row.
    const linkAt = (event) => {
        if (!isInside(viewportRef, event)) return null
        const box = boxOf(viewportRef)
        const at = rows[y + event.y - box.y]
        if (!at) return null
        const column = at.from + event.x - box.x
        if (column >= at.to) return null
        let start = 0
        for (const piece of lines[at.line].pieces) {
            const end = start + piece.text.length
            if (column >= start && column < end) return piece.href ? { line: at.line, href: piece.href } : null
            start = end
        }
        return null
    }
    const sameLink = (a, b) => Boolean(a && b && a.line === b.line && a.href === b.href)

    useInput(
        (_input, key) => {
            if (key.escape) setSelection(null)
            else if (key.upArrow) scrollTo(y - 1)
            else if (key.downArrow) scrollTo(y + 1)
        },
        { isActive: isFocused && !inert },
    )

    useMouse((event) => {
        if (inert) return
        if (event.type === "move" || event.type === "drag") {
            const link = event.type === "move" ? linkAt(event) : null
            if (!sameLink(link, hoveredLink) && (link || hoveredLink)) setHoveredLink(link)
        }
        if (event.type === "up") {
            draggingRef.current = false
            setDragging(false)
            const pressedLink = pressedLinkRef.current
            pressedLinkRef.current = null
            if (selectingRef.current) {
                selectingRef.current = false
                const text = selectionRef.current ? selectedText(lines, selectionRef.current) : ""
                if (movedRef.current) {
                    if (!text) setSelection(null)
                } else if (copyingRef.current) {
                    if (text) copyToClipboard(text)
                    setSelection(null)
                } else if (sameLink(pressedLink, linkAt(event))) openBrowser(pressedLink.href)
            }
            return
        }
        if (event.type === "drag") {
            if (draggingRef.current) scrollToPointer(event.y)
            else if (selectingRef.current) {
                movedRef.current = true
                setSelection({ anchor: anchorRef.current, head: textAt(event) })
            }
            return
        }
        if (event.type === "down" && event.button === "left") {
            const at = lines.length > 0 && isInside(viewportRef, event) ? textAt(event) : null
            const copying = Boolean(at && selectionRef.current && covers(selectionRef.current, at))
            if (!copying) setSelection(null)
            if (!isInside(bodyRef, event)) return
            focus(id)
            if (maxOffset > 0 && isInside(scrollbarRef, event)) {
                draggingRef.current = true
                setDragging(true)
                scrollToPointer(event.y)
            } else if (at) {
                selectingRef.current = true
                movedRef.current = false
                copyingRef.current = copying
                anchorRef.current = at
                pressedLinkRef.current = event.consumed ? null : linkAt(event)
            }
            return
        }
        if (!isInside(bodyRef, event)) return
        if (event.type === "wheelUp") scrollTo(y - WHEEL_STEP)
        else if (event.type === "wheelDown") scrollTo(y + WHEEL_STEP)
    })

    return (
        <SelectionGroup inert={inert}>
            <Box flexDirection="column" {...box}>
                <Box height={1} flexShrink={0} justifyContent="space-between" gap={2}>
                    <Box flexShrink={1} overflow="hidden">
                        {(title || version || note) && (
                            <Selectable
                                lines={[
                                    {
                                        pieces: [
                                            title && { text: title, color: theme.text.primary, bold: true },
                                            version && { text: ` ${version}`, color: theme.text.tertiary },
                                            note && { text: ` · ${note}`, color: theme.text.tertiary },
                                        ],
                                    },
                                ]}
                            />
                        )}
                    </Box>
                    {right && (
                        <Box flexShrink={0}>
                            {typeof right === "string" ? <Selectable lines={[{ text: right, color: theme.text.tertiary }]} /> : right}
                        </Box>
                    )}
                </Box>
                <Rule dashed={isFocused && focusVisible} />
                <Box ref={bodyRef} flexGrow={1} flexBasis={0} flexDirection="row" overflow="hidden">
                    <Box ref={viewportRef} flexGrow={1} flexDirection="column" overflow="hidden">
                        {lines.length === 0
                            ? empty
                            : rows
                                  .slice(y, y + height)
                                  .map((row, i) => (
                                      <LogLine
                                          key={y + i}
                                          line={lines[row.line]}
                                          row={row}
                                          range={rangeOf(selection, row.line)}
                                          hoveredHref={hoveredLink?.line === row.line ? hoveredLink.href : null}
                                      />
                                  ))}
                    </Box>
                    <Box ref={scrollbarRef} width={1} flexDirection="column">
                        <Scrollbar height={height} offset={y} total={rows.length} active={dragging} />
                    </Box>
                </Box>
            </Box>
        </SelectionGroup>
    )
}

// The rows of the lines at a width, each { line, from, to }: the index of its line and the
// columns of its text in it. The runner adds its lines to the same array and changes the line of a
// step when it ends, so they are counted again on each render; the rows of a line are kept for as
// long as its text and the width do not change, so that a new line costs only its own.
function useRows(lines, width) {
    const cache = useRef({ width: null, rows: new WeakMap() })
    if (cache.current.width !== width) cache.current = { width, rows: new WeakMap() }
    const { rows } = cache.current
    return lines.flatMap((line, index) => {
        let cached = rows.get(line)
        if (cached?.plain !== line.plain) rows.set(line, (cached = { plain: line.plain, ranges: wrap(line.plain, width) }))
        return cached.ranges.map(([from, to]) => ({ line: index, from, to }))
    })
}

// The [from, to) of each row of a text at a width: at the last space that fits, which goes in
// neither row, or at the width when there is none.
function wrap(text, width) {
    if (!width || width < 1 || text.length <= width) return [[0, text.length]]
    const ranges = []
    let from = 0
    while (text.length - from > width) {
        const space = text.lastIndexOf(" ", from + width)
        if (space > from) {
            ranges.push([from, space])
            from = space + 1
        } else {
            ranges.push([from, from + width])
            from += width
        }
    }
    ranges.push([from, text.length])
    return ranges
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

// Whether the selection covers a point of the text, { line, column }.
function covers(selection, { line, column }) {
    const range = rangeOf(selection, line)
    return Boolean(range) && column >= range[0] && column < range[1]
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

// A row of a line in its colours, with the part in the selection, if any, on the colour of the
// selection. hoveredHref: the link of the line under the pointer, in mist.
function LogLine({ line, row, range, hoveredHref }) {
    const base = KIND_COLORS[line.kind]
    const own = slice(line.pieces, row.from, row.to)
    const shifted = range && [Math.max(0, range[0] - row.from), range[1] - row.from]
    const pieces = shifted && shifted[1] > 0 ? split(own, shifted) : own
    const selected = shifted && shifted[1] > 0 && shifted[0] <= row.to - row.from
    if (pieces.length === 0) return <Text backgroundColor={selected ? SELECTION : undefined}> </Text>
    return (
        <Text wrap="truncate-end">
            {pieces.map((piece, i) => (
                <Text
                    key={i}
                    color={
                        piece.selected
                            ? theme.text.primary
                            : piece.href
                              ? piece.href === hoveredHref
                                  ? palette.mist
                                  : palette.blue
                              : (piece.fg ?? base)
                    }
                    backgroundColor={piece.selected ? SELECTION : undefined}
                    bold={piece.bold}
                    underline={Boolean(piece.href)}
                >
                    {piece.text}
                </Text>
            ))}
        </Text>
    )
}

// The pieces of a line between two columns.
function slice(pieces, from, to) {
    const result = []
    let at = 0
    for (const piece of pieces) {
        const start = at
        at += piece.text.length
        if (at <= from || start >= to) continue
        result.push({ ...piece, text: piece.text.slice(Math.max(0, from - start), to - start) })
    }
    return result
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
