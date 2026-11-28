import { useRef } from "react"
import { Box, Text, useBoxMetrics } from "ink"
import { theme } from "../theme.js"
import { line } from "./Frame.jsx"

// A line across its parent, ─────, which parts the header, the content and the bottom of a
// screen, like pine does, instead of a box around each part. dashed: ─ ─ ─ in --brand-ring, for
// the focus of what is under it, like the dashed line of a Frame. Only ─, which every monospace
// font has, Monaco too.
export function Rule({ dashed = false, ...box }) {
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
    return (
        <Box ref={ref} height={1} flexShrink={0} {...box}>
            <Text color={dashed ? theme.brand.ring : theme.border.default} wrap="truncate">
                {line(width, dashed)}
            </Text>
        </Box>
    )
}

// A line down its parent, │, which parts two columns. background: that of what it is on, which its
// border does not take from it.
export function VerticalRule({ background = theme.bg.page, ...box }) {
    return (
        <Box
            width={1}
            flexShrink={0}
            borderStyle="single"
            borderTop={false}
            borderRight={false}
            borderBottom={false}
            borderColor={theme.border.default}
            borderBackgroundColor={background}
            {...box}
        />
    )
}
