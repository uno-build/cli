import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from "react"
import { Box, Text, measureElement, useBoxMetrics, useInput } from "ink"
import { copyToClipboard, holdSelection } from "../clipboard.js"
import { useMouse } from "../mouse.js"
import { palette } from "../theme.js"

// What the mouse selects, as a terminal would, which it cannot while the TUI takes the mouse: one
// selection for every Selectable and SelectableCell on screen, which a drag makes that starts on one
// of them, on the brand colour. A click on it copies it and lets it go, which the bar at the bottom
// says, as it says meanwhile how to copy it (see clipboard.js): the click is its own, and what it
// falls on, like a link in a cell, does nothing (see useMouse, consumed). A click anywhere else, or
// Esc, lets it go. What is not content, like the header, the tabs, the bar at the bottom or the
// buttons, is not one of them, and neither are the lines of a log, which select apart, in the same
// way (see LogView), since they go on past what is in view.
//
// The selection does not go past the SelectionGroup it started in, like a table, and nothing in an
// inert group is selected, like a screen under the account or under a dialog. In a group, it goes
// from the character the drag starts at to the one under the pointer, in the order they are read,
// line by line, as a terminal selects, and copies them with a line break for each row of the screen
// and a space where there is room between them. In a grid group, like a table, it is the rectangle
// between them, as a spreadsheet selects, and whatever is in it is selected whole: it copies a tab
// between them and a row a line.

const SELECTION = palette.brand[700]

const Selection = createContext(null)
const Group = createContext({ id: "root", inert: false, grid: false })

// At the root of what the TUI draws, under the MouseContext.
export function SelectionProvider({ children }) {
    // Every Selectable and SelectableCell on screen, by its id (see useRegister).
    const spans = useRef(new Map())
    // Kept in a ref too, for the events that come before it is drawn.
    const [selection, setSelectionState] = useState(null)
    const selectionRef = useRef(null)
    // The drag the button went down for, until it is released: { group, grid, anchor, head, moved,
    // copy }, copy being whether it went down on what is selected.
    const drag = useRef(null)

    const setSelection = (next) => {
        selectionRef.current = next
        setSelectionState(next)
        holdSelection("screen", Boolean(next))
    }

    useEffect(() => () => holdSelection("screen", false), [])

    useInput((_input, key) => {
        if (key.escape && selectionRef.current) setSelection(null)
    })

    useMouse(
        (event) => {
            if (event.type === "down" && event.button === "left") {
                const copy = Boolean(selectionRef.current && isSelectedAt(spans.current, selectionRef.current, event))
                if (copy) event.consumed = true
                else setSelection(null)
                const span = spanAt(spans.current, event)
                drag.current = span && { group: span.group, grid: span.grid, anchor: event, head: event, moved: false, copy }
            } else if (event.type === "drag" && drag.current) {
                drag.current = { ...drag.current, head: event, moved: true }
                setSelection(areaOf(drag.current))
            } else if (event.type === "up" && drag.current) {
                const { moved, copy } = drag.current
                drag.current = null
                const text = selectionRef.current ? selectedText(spans.current, selectionRef.current) : ""
                if (moved) {
                    if (!text.trim()) setSelection(null)
                } else if (copy) {
                    if (text.trim()) copyToClipboard(text)
                    setSelection(null)
                }
            }
        },
        { first: true },
    )

    // Lets the selection go once nothing of its group is on screen to show it, like when its tab
    // closes or a dialog opens over it.
    const forget = (group) => {
        const current = selectionRef.current
        if (!current || current.group !== group) return
        for (const span of spans.current.values()) if (span.group === group && !span.inert) return
        setSelection(null)
    }

    const value = useMemo(
        () => ({ spans: spans.current, selection, clear: () => setSelection(null), forget }),
        [selection],
    )
    return <Selection.Provider value={value}>{children}</Selection.Provider>
}

// What a selection does not go past, like a table. inert: nothing in it is selected, nor in the
// groups inside it. grid: it selects a rectangle, like a spreadsheet (see SelectionProvider).
export function SelectionGroup({ inert = false, grid = false, children }) {
    const parent = useContext(Group)
    const id = useId()
    const value = useMemo(() => ({ id, inert: parent.inert || inert, grid }), [id, parent.inert, inert, grid])
    return <Group.Provider value={value}>{children}</Group.Provider>
}

// Lets the selection go, for what moves what it was of, like a new row on top of a table.
export function useClearSelection() {
    return useContext(Selection)?.clear ?? (() => {})
}

// Lines of text that the selection takes, each on its own row.
// lines: [{ text, color, bold, underline, full } or { pieces: [{ text, color, bold, underline }],
// full }], falsy ones left out. full: what the line copies when all of it is selected.
// wrap: truncate, each line on a row that loses its end when it does not fit; truncate-start, its
// start; or wrap, at the width of the box, between words, or inside a word longer than a row, with
// the box as wide as what it is in. A row that shows cut is selected whole, and copies whole, like a
// cell. align: left or center, each row. inert: it is not selected. The rest goes to its Box.
export function Selectable({ lines, wrap = "truncate", align = "left", inert = false, ...box }) {
    const ref = useRef(null)
    const nodes = useRef(new Map())
    const { width } = useBoxMetrics(ref)
    const shown = lines.filter(Boolean).map(normalize)
    const rows = layout(shown, wrap === "wrap" && width > 0 ? width : Infinity)
    const selection = useRegister({ kind: "text", lines: shown, rows, nodes: nodes.current }, inert)

    const place = (index) => (node) => (node ? nodes.current.set(index, node) : nodes.current.delete(index))
    return (
        <Box ref={ref} flexDirection="column" minWidth={0} alignSelf={wrap === "wrap" ? "stretch" : undefined} {...box}>
            {rows.map((row, index) => {
                const node = nodes.current.get(index)
                const range = selection && node ? offsetsOf(selection, row, node) : null
                return (
                    <Box key={index} justifyContent={align === "center" ? "center" : "flex-start"} minWidth={0}>
                        <Box ref={place(index)} flexShrink={1} minWidth={0} overflow="hidden">
                            <Text wrap={wrap === "truncate-start" ? "truncate-start" : "truncate-end"}>
                                {piecesOf(shown[row.line].pieces, row, range).map((piece, at) => (
                                    <Text
                                        key={at}
                                        color={piece.color}
                                        bold={piece.bold}
                                        underline={piece.underline}
                                        backgroundColor={piece.selected ? SELECTION : undefined}
                                    >
                                        {piece.text}
                                    </Text>
                                ))}
                            </Text>
                        </Box>
                    </Box>
                )
            })}
        </Box>
    )
}

// Something the selection takes whole, like a cell of a table or a link, with the brand colour behind
// it while it is selected: a Box, which the rest goes to, around what it shows.
// value: what it copies, its whole text even when it shows cut; nothing when null or empty.
// wide: in a grid, it is under every column, like the second row of an item of a JobList, and any
// rectangle over its rows takes it. inert: it is not selected.
export function SelectableCell({ value, wide = false, inert = false, children, ...box }) {
    const ref = useRef(null)
    const selection = useRegister({ kind: "cell", value, wide, ref }, inert)
    const selected = Boolean(selection && ref.current && coverOf(selection, placeOf(ref.current), wide))
    return (
        <Box ref={ref} backgroundColor={selected ? SELECTION : undefined} {...box}>
            {children}
        </Box>
    )
}

// Keeps what a Selectable or a SelectableCell is in the spans of the provider, with its group, while
// it is on screen; and gives the selection when it is of its group.
function useRegister(span, inert) {
    const context = useContext(Selection)
    const group = useContext(Group)
    const id = useId()
    const off = inert || group.inert
    context?.spans.set(id, { ...span, group: group.id, grid: group.grid, inert: off })
    // forget changes with the selection, which these effects must not follow.
    const forget = useRef(null)
    forget.current = context?.forget
    useEffect(() => {
        if (off) forget.current?.(group.id)
    }, [off])
    useEffect(
        () => () => {
            context?.spans.delete(id)
            forget.current?.(group.id)
        },
        [context?.spans],
    )
    return !off && context?.selection?.group === group.id ? context.selection : null
}

function normalize(line) {
    const pieces = (line.pieces ?? [line]).filter(Boolean)
    return { pieces, text: pieces.map((piece) => piece.text ?? "").join(""), full: line.full }
}

// The rows of the lines at a width, each { line, start, end }: the index of its line, and the
// offsets of its text in it.
function layout(lines, width) {
    const rows = []
    lines.forEach(({ text }, line) => {
        for (const [start, end] of wrapText(text, width)) rows.push({ line, start, end })
    })
    return rows
}

// Where a text wraps at a width: [start, end] of each row, without the spaces it breaks at.
function wrapText(text, width) {
    const rows = []
    let start = 0
    while (text.length - start > width) {
        const space = text.lastIndexOf(" ", start + width)
        const end = space > start ? space : start + width
        rows.push([start, end])
        start = end
        while (text[start] === " ") start++
    }
    rows.push([start, text.length])
    return rows
}

// What a drag covers: from its first point to its last, in the order they are read, and in a grid
// the rectangle between them.
function areaOf({ group, grid, anchor, head }) {
    const first = anchor.y < head.y || (anchor.y === head.y && anchor.x <= head.x)
    const [start, end] = first ? [anchor, head] : [head, anchor]
    return {
        group,
        grid,
        start: { x: start.x, y: start.y },
        end: { x: end.x, y: end.y },
        left: Math.min(anchor.x, head.x),
        right: Math.max(anchor.x, head.x),
    }
}

// Where something is drawn, in the cells of the terminal.
function placeOf(node) {
    const { x, y, width, height } = measureElement(node)
    return { x, y, width, height: Math.max(height, 1) }
}

// The columns of a place that the selection covers, [from, to), or null. In a grid, all of them, of
// what has a row in the rectangle and a column in it, or is wide. Else those that are read between
// its points: all of them on the rows between.
function coverOf(area, place, wide = false) {
    if (place.y + place.height - 1 < area.start.y || place.y > area.end.y) return null
    if (area.grid) {
        if (!wide && (place.x + place.width - 1 < area.left || place.x > area.right)) return null
        return [0, place.width]
    }
    const clamp = (value) => Math.max(0, Math.min(place.width, value))
    const from = place.y === area.start.y ? clamp(area.start.x - place.x) : 0
    const to = place.y + place.height - 1 === area.end.y ? clamp(area.end.x - place.x + 1) : place.width
    return from < to ? [from, to] : null
}

// The offsets of the text of a row that the selection covers, in its line, or null: all of it when
// it shows cut, or in a grid.
function offsetsOf(area, row, node) {
    const place = placeOf(node)
    const columns = coverOf(area, place)
    if (!columns) return null
    const cut = row.end - row.start > place.width
    return cut || area.grid ? [row.start, row.end] : [row.start + columns[0], row.start + columns[1]]
}

// The pieces of a row, from the pieces of its line, cut where the selection starts and ends, those
// inside it marked selected.
function piecesOf(pieces, row, range) {
    const out = []
    let start = 0
    for (const piece of pieces) {
        const text = piece.text ?? ""
        const from = Math.max(start, row.start)
        const to = Math.min(start + text.length, row.end)
        const cuts = [from, to, ...(range ?? [])].filter((cut) => cut >= from && cut <= to).sort((a, b) => a - b)
        for (let i = 0; i < cuts.length - 1; i++) {
            if (cuts[i] === cuts[i + 1]) continue
            out.push({
                ...piece,
                text: text.slice(cuts[i] - start, cuts[i + 1] - start),
                selected: Boolean(range) && cuts[i] >= range[0] && cuts[i + 1] <= range[1],
            })
        }
        start += text.length
    }
    return out
}

// The places of a span, each { node, row }: the rows of a Selectable, or the box of a SelectableCell.
function placesOf(span) {
    if (span.kind === "cell") return span.ref.current ? [{ node: span.ref.current }] : []
    return span.rows.flatMap((row, index) => (span.nodes.has(index) ? [{ node: span.nodes.get(index), row }] : []))
}

// Whether the pointer is on what the selection covers: on the characters of a row it covers, or on
// a cell it covers.
function isSelectedAt(spans, area, { x, y }) {
    for (const span of spans.values()) {
        if (span.inert || span.group !== area.group) continue
        for (const { node, row } of placesOf(span)) {
            const place = placeOf(node)
            if (y < place.y || y >= place.y + place.height) continue
            const cut = row && row.end - row.start > place.width
            const columns = coverOf(area, place, span.wide)
            if (!columns) continue
            const [from, to] = !row || cut || area.grid ? [0, place.width] : columns
            if (x >= place.x + from && x < place.x + to) return true
        }
    }
    return false
}

// The span whose text or box is under the pointer, or null.
function spanAt(spans, { x, y }) {
    for (const span of spans.values()) {
        if (span.inert) continue
        for (const { node } of placesOf(span)) {
            const place = placeOf(node)
            if (y >= place.y && y < place.y + place.height && x >= place.x && x < place.x + place.width) return span
        }
    }
    return null
}

// What the selection copies (see SelectionProvider), from the parts of what it covers, each with
// where it starts and ends on screen.
function selectedText(spans, area) {
    const parts = []
    for (const span of spans.values()) {
        if (span.inert || span.group !== area.group) continue
        if (span.kind === "cell") {
            const node = span.ref.current
            const place = node && placeOf(node)
            if (!place || !span.value || !coverOf(area, place, span.wide)) continue
            parts.push({ x: place.x, y: place.y, end: { x: place.x + place.width, y: place.y + place.height - 1 }, text: String(span.value) })
            continue
        }
        span.lines.forEach((line, index) => {
            let from = Infinity
            let to = -Infinity
            let first = null
            let end = null
            for (const { node, row } of placesOf(span)) {
                if (row.line !== index) continue
                const place = placeOf(node)
                const offsets = offsetsOf(area, row, node)
                if (!offsets) continue
                from = Math.min(from, offsets[0])
                to = Math.max(to, offsets[1])
                first ??= { x: place.x + (offsets[0] - row.start), y: place.y }
                end = { x: place.x + Math.min(place.width, offsets[1] - row.start), y: place.y }
            }
            if (!first) return
            const whole = from === 0 && to >= line.text.length
            parts.push({ ...first, end, text: whole && line.full ? line.full : line.text.slice(from, to) })
        })
    }
    parts.sort((a, b) => a.y - b.y || a.x - b.x)
    let text = ""
    let previous = null
    for (const part of parts) {
        if (previous) {
            if (part.y !== previous.end.y) text += "\n"
            else if (area.grid) text += "\t"
            else if (part.x > previous.end.x) text += " "
        }
        text += part.text
        previous = part
    }
    return text
}
