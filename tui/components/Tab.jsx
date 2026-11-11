import { useId, useRef, useState } from "react"
import { Box, Text, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { line } from "./Frame.jsx"

// A tab of the header, like ▣ Local: a symbol and a label, three rows high with the label in the
// middle, and a line on its right that parts it from the next one. The active one has the brand
// tint, and the colours belong to the mouse: it lightens on hover. The focus is a dashed box
// inside it, in --brand-ring, once a key is pressed (see focus.js). A click selects it, and so do
// Enter and Space with focus (Tab). inert: it takes no focus, keys nor clicks.
// disabled: inert, and in the grey of what cannot be used, for a screen where it means nothing.
export function Tab({ symbol, label, active, onSelect, inert: inertGiven = false, disabled = false }) {
    const inert = inertGiven || disabled
    const id = useId()
    const { isFocused } = useFocus({ id, isActive: !inert })
    const focusVisible = useFocusVisible()
    const showsFocus = isFocused && focusVisible
    const { focus } = useFocusManager()
    const ref = useRef(null)
    const [hovered, setHovered] = useState(false)

    useInput(
        (input, key) => {
            if (key.return || input === " ") onSelect()
        },
        { isActive: isFocused && !inert },
    )

    useMouse((event) => {
        if (inert) {
            if (hovered) setHovered(false)
            return
        }
        const inside = isInside(ref, event)
        if (event.type === "move") setHovered(inside)
        if (event.type === "down" && event.button === "left" && inside) {
            focus(id)
            onSelect()
        }
    })

    const background = active ? (hovered ? palette.brand[900] : palette.brand[950]) : hovered ? palette.ink[800] : undefined
    // Three columns on each side of "▣ Local"; the box of the focus sits in the first of them.
    const width = label.length + 8
    const edge = (left, right) => (showsFocus ? ` ${left}${line(width - 4, true)}${right} ` : " ".repeat(width))
    const ring = theme.brand.ring
    return (
        <Box
            ref={ref}
            flexDirection="column"
            backgroundColor={background}
            borderStyle="single"
            borderTop={false}
            borderBottom={false}
            borderLeft={false}
            borderColor={theme.border.default}
            borderBackgroundColor={theme.bg.page}
        >
            <Text color={ring}>{edge("┌", "┐")}</Text>
            <Text>
                <Text color={ring}>{showsFocus ? " │ " : "   "}</Text>
                <Text color={disabled ? theme.text.disabled : active ? theme.brand.text : theme.text.tertiary}>{symbol}</Text>
                <Text
                    color={disabled ? theme.text.disabled : active ? theme.text.primary : theme.text.secondary}
                    bold={active && !disabled}
                >
                    {" "}
                    {label}
                </Text>
                <Text color={ring}>{showsFocus ? " │ " : "   "}</Text>
            </Text>
            <Text color={ring}>{edge("└", "┘")}</Text>
        </Box>
    )
}
