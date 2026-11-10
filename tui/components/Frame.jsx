import { useRef } from "react"
import { Box, Text, useBoxMetrics } from "ink"
import { theme } from "../theme.js"

// A line of n cells, solid (────) or dashed (─ ─ ─). The dashes are ─ with a space between them,
// not ┄ or ╌: Monaco, the font of Terminal.app, has neither, and a glyph it lacks comes from
// another font that does not line up. A dashed line starts with a dash.
export function line(n, dashed = false) {
    if (n <= 0) return ""
    if (!dashed) return "─".repeat(n)
    return Array.from({ length: n }, (_, i) => (i % 2 === 0 ? "─" : " ")).join("")
}

// A box with a line around it, and a title in its top line, on the left, and a note on the right,
// like ┌─ LOGS ──────── iPhone 11 (simulator) ─┐. Ink draws borders but no titles, and only with
// one character for each side, so the whole border is drawn here, to the size the box takes.
// dashed: the line is dashed, in the colour of focus (--brand-ring), to show that what is inside
// has the focus. Only lines that every monospace font has (┌ ┐ └ ┘ ─ │), so it lines up in
// Terminal.app with Monaco too.
// lineBackground is the background of the line: the page by default, and that of the dialog for
// a box over others.
export function Frame({
    title,
    right,
    dashed = false,
    borderColor = theme.border.default,
    titleColor = theme.text.secondary,
    rightColor = theme.text.tertiary,
    backgroundColor,
    lineBackground = theme.bg.page,
    children,
    ...box
}) {
    const ref = useRef(null)
    const innerRef = useRef(null)
    const { width } = useBoxMetrics(ref)
    const { height } = useBoxMetrics(innerRef)
    const color = dashed ? theme.brand.ring : borderColor

    return (
        <Box ref={ref} flexDirection="column" {...box}>
            <Box height={1} flexShrink={0}>
                {width > 0 && (
                    <TopLine {...{ width, title, right, dashed, color, titleColor, rightColor, lineBackground }} />
                )}
            </Box>
            <Box flexGrow={1} flexBasis={0} flexDirection="row" overflow="hidden">
                <Side height={height} dashed={dashed} color={color} background={lineBackground} />
                <Box
                    ref={innerRef}
                    flexGrow={1}
                    flexDirection="column"
                    backgroundColor={backgroundColor}
                    overflow="hidden"
                >
                    {children}
                </Box>
                <Side height={height} dashed={dashed} color={color} background={lineBackground} />
            </Box>
            <Box height={1} flexShrink={0}>
                {width > 0 && (
                    <Text color={color} backgroundColor={lineBackground}>
                        {`└${line(width - 2, dashed)}┘`}
                    </Text>
                )}
            </Box>
        </Box>
    )
}

// ┌─ TITLE ───── NOTE ─┐: the title from the fourth cell, and the note up to the fourth from the
// end, each with a space on both sides. Dashed, each cell of the line is a dash or a gap by its
// column, odd or even, with the title and the note laid over it: two dashes never meet, however
// long the texts are, and next to a text there may be two spaces at most.
function TopLine({ width, title, right, dashed, color, titleColor, rightColor, lineBackground }) {
    const cell = (x) => (x === 0 ? "┌" : x === width - 1 ? "┐" : dashed && x % 2 === 0 ? " " : "─")
    const cells = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, i) => cell(from + i)).join("")

    const fillStart = title ? title.length + 4 : 1
    // Room for the note: the rest, but for its two spaces, the ─┐ of the end and a cell of line.
    // A note that does not fit is cut from its start, which keeps the end of a name in view.
    const room = width - fillStart - 5
    let note = right ?? ""
    if (note.length > room) note = room >= 2 ? `…${note.slice(-(room - 1))}` : ""
    const fillEnd = note ? width - note.length - 4 : width - 1

    return (
        <Text wrap="truncate" backgroundColor={lineBackground}>
            <Text color={color}>{title ? `${cells(0, 2)} ` : cells(0, 1)}</Text>
            {title && (
                <Text color={titleColor} bold>
                    {title}{" "}
                </Text>
            )}
            <Text color={color}>{cells(fillStart, fillEnd)}</Text>
            {note && <Text color={rightColor}> {note} </Text>}
            <Text color={color}>{note ? "─┐" : cells(width - 1, width)}</Text>
        </Text>
    )
}

// One side of the box, a row of │ for each row of the inside; dashed, every other one.
function Side({ height, dashed, color, background }) {
    return (
        <Box width={1} flexShrink={0} flexDirection="column">
            {Array.from({ length: height }, (_, i) => (
                <Text key={i} color={color} backgroundColor={background}>
                    {dashed && i % 2 === 1 ? " " : "│"}
                </Text>
            ))}
        </Box>
    )
}
