import { useEffect, useRef, useState } from "react"
import { Box, Text } from "ink"
import { copyToClipboard } from "../clipboard.js"
import { isInside, useMouse } from "../mouse.js"
import { theme } from "../theme.js"

// How long "copied" shows after a click.
const COPIED_FOR = 1500

// Text that a click copies, since the terminal cannot select while the TUI takes the mouse: value,
// whole, even when what shows is cut, with "copied" after it for a moment, in green. It lightens
// under the pointer. color and wrap: those of its text. inert: it takes no clicks.
export function Copyable({ value, color = theme.text.tertiary, wrap = "truncate-end", inert = false, children }) {
    const ref = useRef(null)
    const [hovered, setHovered] = useState(false)
    const [copied, setCopied] = useState(false)

    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(false), COPIED_FOR)
        return () => clearTimeout(timer)
    }, [copied])

    useMouse((event) => {
        if (inert) {
            if (hovered) setHovered(false)
            return
        }
        const inside = isInside(ref, event)
        if (event.type === "move" && inside !== hovered) setHovered(inside)
        if (event.type === "down" && event.button === "left" && inside) {
            copyToClipboard(value)
            setCopied(true)
        }
    })

    return (
        <Box gap={2}>
            <Box ref={ref} flexShrink={1} overflow="hidden">
                <Text color={hovered ? theme.text.primary : color} wrap={wrap}>
                    {children}
                </Text>
            </Box>
            {copied && (
                <Box flexShrink={0}>
                    <Text color={theme.status.success}>copied</Text>
                </Box>
            )}
        </Box>
    )
}
