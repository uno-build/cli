import { useRef } from "react"
import { Box, Text, useBoxMetrics } from "ink"
import { theme } from "../theme.js"

// A box with a single line border and a title in its top line, on the left, and a note on the
// right, like ┌─ LOGS ──────── iPhone 11 (simulator) ─┐. Ink draws borders but no titles, so the
// top line is drawn here, as text, to the width the box takes. Only lines that every monospace
// font has (┌ ┐ └ ┘ ─ │), so it lines up in Terminal.app with Monaco too.
// lineBackground is the background of the border, which Ink leaves to the terminal otherwise:
// the page by default, and that of the dialog for a box over others.
export function Frame({
    title,
    right,
    borderColor = theme.border.default,
    titleColor = theme.text.secondary,
    rightColor = theme.text.tertiary,
    backgroundColor,
    lineBackground = theme.bg.page,
    children,
    ...box
}) {
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)

    return (
        <Box ref={ref} flexDirection="column" {...box}>
            <Box height={1} flexShrink={0}>
                {width > 0 && <TopLine {...{ width, title, right, borderColor, titleColor, rightColor, lineBackground }} />}
            </Box>
            <Box
                flexGrow={1}
                flexBasis={0}
                flexDirection="column"
                borderStyle="single"
                borderTop={false}
                borderColor={borderColor}
                borderBackgroundColor={lineBackground}
                backgroundColor={backgroundColor}
                overflow="hidden"
            >
                {children}
            </Box>
        </Box>
    )
}

function TopLine({ width, title, right, borderColor, titleColor, rightColor, lineBackground }) {
    // ┌─ title ─── right ─┐: the title and the note each with a space on both sides.
    const left = title ? `┌─ ` : "┌─"
    const titleText = title ? `${title} ` : ""
    let rightText = right ? ` ${right}` : ""
    const end = right ? " ─┐" : "─┐"
    const room = width - left.length - titleText.length - end.length
    // A note that does not fit is cut from its start, which keeps the end of a name in view.
    if (rightText.length > room - 1) rightText = room > 2 ? ` …${right.slice(-(room - 3))}` : ""
    const fill = Math.max(0, room - rightText.length)

    return (
        <Text wrap="truncate" backgroundColor={lineBackground}>
            <Text color={borderColor}>{left}</Text>
            <Text color={titleColor} bold>
                {titleText}
            </Text>
            <Text color={borderColor}>{"─".repeat(fill)}</Text>
            <Text color={rightColor}>{rightText}</Text>
            <Text color={borderColor}>{end}</Text>
        </Text>
    )
}
