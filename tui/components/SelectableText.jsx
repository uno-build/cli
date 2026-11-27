import { useRef, useState } from "react"
import { Box, Text, measureElement, useBoxMetrics } from "ink"
import { copyToClipboard } from "../clipboard.js"
import { useMouse } from "../mouse.js"
import { palette } from "../theme.js"

// Lines of text that the mouse selects as a terminal would, which it cannot while the TUI takes the
// mouse: a drag selects from the character it starts at to the one under the pointer, on the brand
// colour, and copies them when the button is released, with the line breaks between lines; then
// onCopied is called, to say so. A click lets the selection go.
//
// lines: [{ text, color }]. Each one wraps at the width of the box, between words, or inside a word
// longer than a row; what is copied is the text itself, with the spaces where it wraps.
// inert: nothing is selected.
export function SelectableText({ lines, inert = false, onCopied }) {
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    const [selection, setSelection] = useState(null)
    const drag = useRef(null)

    const rows = layout(lines, Math.max(width, 1))
    const text = lines.map((line) => line.text).join("\n")

    // The offset in text of the character under the pointer, or null out of the box.
    const offsetAt = ({ x, y }, clamp = false) => {
        if (!ref.current) return null
        const box = measureElement(ref.current)
        const inside = x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
        if (!inside && !clamp) return null
        const row = rows[Math.min(Math.max(y - box.y, 0), rows.length - 1)]
        if (!row) return null
        return row.start + Math.min(Math.max(x - box.x, 0), row.text.length)
    }

    useMouse((event) => {
        if (inert) return
        if (event.type === "down" && event.button === "left") {
            setSelection(null)
            const offset = offsetAt(event)
            drag.current = offset === null ? null : { anchor: offset, moved: false }
        } else if (event.type === "drag" && drag.current) {
            const head = offsetAt(event, true)
            if (head === null) return
            drag.current = { ...drag.current, head, moved: true }
            setSelection(range(drag.current.anchor, head))
        } else if (event.type === "up" && drag.current) {
            const { anchor, head, moved } = drag.current
            drag.current = null
            if (!moved) return
            const [from, to] = range(anchor, head)
            const copied = text.slice(from, to)
            if (!copied.trim()) return
            copyToClipboard(copied)
            onCopied?.(copied)
        }
    })

    return (
        <Box ref={ref} flexDirection="column">
            {rows.map((row, index) => {
                const [from, to] = selection ?? [0, 0]
                const start = Math.min(Math.max(from - row.start, 0), row.text.length)
                const end = Math.min(Math.max(to - row.start, 0), row.text.length)
                return (
                    <Text key={index} color={row.color} wrap="truncate">
                        {row.text.slice(0, start)}
                        <Text backgroundColor={palette.brand[700]}>{row.text.slice(start, end)}</Text>
                        {row.text.slice(end)}
                    </Text>
                )
            })}
        </Box>
    )
}

// From the lower offset to the one after the higher, so that the character under the pointer is in.
const range = (a, b) => [Math.min(a, b), Math.max(a, b) + 1]

// The rows the lines take at the width given, each { text, color, start }, start being its offset
// in the lines joined by line breaks.
function layout(lines, width) {
    const rows = []
    let offset = 0
    for (const { text, color } of lines) {
        for (const [start, end] of wrap(text, width)) {
            rows.push({ text: text.slice(start, end), color, start: offset + start })
        }
        offset += text.length + 1
    }
    return rows
}

// Where a text wraps at a width: [start, end] of each row, without the spaces it breaks at.
function wrap(text, width) {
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
