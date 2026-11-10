import { useId, useRef, useState } from "react"
import { Box, Text, useFocus, useFocusManager, useInput } from "ink"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"

// One row of solid colour with the label in the middle, with no border: a border in a terminal
// takes a whole cell, so a framed button turns into a box inside a box.
//
// The look of each variant in each state, from the tokens of the design system.
// primary: brand fill with a dark label (--brand-solid / --brand-on-solid, never white on #8080FD).
// secondary: a raised fill, lighter on hover and press.
// tinted: a brand tint with a light brand label, for actions that belong to a row, like stop.
// Keyboard focus is seen without a ring: the button lightens, and its label turns bold.
const LOOKS = {
    primary: {
        idle: { bg: theme.brand.solid, fg: theme.brand.onSolid },
        focus: { bg: theme.brand.solidHover, fg: theme.brand.onSolid },
        hover: { bg: theme.brand.solidHover, fg: theme.brand.onSolid },
        active: { bg: theme.brand.solidActive, fg: theme.brand.onSolid },
    },
    secondary: {
        idle: { bg: palette.ink[700], fg: theme.text.primary },
        focus: { bg: palette.brand[950], fg: theme.brand.text },
        hover: { bg: palette.ink[600], fg: theme.text.primary },
        active: { bg: palette.ink[500], fg: theme.text.primary },
    },
    tinted: {
        idle: { bg: palette.brand[900], fg: palette.brand[200] },
        focus: { bg: palette.brand[800], fg: palette.brand[100] },
        hover: { bg: palette.brand[800], fg: palette.brand[100] },
        active: { bg: palette.brand[700], fg: palette.brand[50] },
    },
}

// A button that takes focus with Tab / Shift+Tab and is pressed with Enter or Space,
// or with a click: it fires when the left button is released over it, like a native button.
// inert: it takes no focus, keys nor clicks, while something covers it, like a dialog.
// grow: it takes the width of its parent, with the label in the middle.
// id: to give it the focus from outside, with focus(id) of useFocusManager.
export function Button({ id: givenId, label, onPress, variant = "secondary", autoFocus = false, inert = false, grow = false }) {
    const autoId = useId()
    const id = givenId ?? autoId
    const { isFocused } = useFocus({ autoFocus, id, isActive: !inert })
    const { focus } = useFocusManager()
    const ref = useRef(null)
    const pressedRef = useRef(false)
    const [pressed, setPressed] = useState(false)
    const [hovered, setHovered] = useState(false)

    useInput(
        (input, key) => {
            if (key.return || input === " ") onPress?.()
        },
        { isActive: isFocused && !inert },
    )

    useMouse((event) => {
        if (inert) {
            if (hovered) setHovered(false)
            return
        }
        const inside = isInside(ref, event)
        if (event.type === "move" || event.type === "drag") setHovered(inside)

        if (event.type === "down" && event.button === "left" && inside) {
            pressedRef.current = true
            setPressed(true)
            focus(id)
        } else if (event.type === "up" && pressedRef.current) {
            pressedRef.current = false
            setPressed(false)
            if (inside) onPress?.()
        }
    })

    const state = pressed ? "active" : hovered ? "hover" : isFocused ? "focus" : "idle"
    const look = LOOKS[variant][state]
    return (
        <Box
            ref={ref}
            backgroundColor={look.bg}
            paddingX={2}
            flexShrink={0}
            flexGrow={grow ? 1 : 0}
            justifyContent="center"
        >
            <Text color={look.fg} bold={variant === "primary" || isFocused}>
                {label}
            </Text>
        </Box>
    )
}
