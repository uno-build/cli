import { useId, useRef, useState } from "react"
import { Box, Text, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"

// A tab of the header, one row high like the tabs of pine: its label with a space on each side.
// The active one is the brand fill with a dark label (--brand-solid / --brand-on-solid, never
// white on #8080FD), the others are grey, and the colours belong to the mouse: it lightens on
// hover. A row has no room for the dashed box of the focus, so the focus underlines the label
// instead, once a key is pressed (see focus.js). A click selects it, and so do Enter and Space
// with focus (Tab). inert: it takes no focus, keys nor clicks.
// disabled: inert, and in the grey of what cannot be used, for a screen where it means nothing.
export function Tab({ label, active, onSelect, inert: inertGiven = false, disabled = false }) {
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

    const look = disabled
        ? { fg: theme.text.disabled }
        : active
          ? { bg: hovered ? theme.brand.solidHover : theme.brand.solid, fg: theme.brand.onSolid }
          : { bg: hovered ? palette.ink[700] : undefined, fg: hovered ? theme.text.primary : theme.text.tertiary }
    return (
        <Box ref={ref} flexShrink={0} backgroundColor={look.bg}>
            <Text color={look.fg} bold={active && !disabled}>
                {" "}
                <Text underline={showsFocus}>{label}</Text>{" "}
            </Text>
        </Box>
    )
}
