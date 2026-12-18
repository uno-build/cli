import { useId, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { line } from "./Frame.jsx"

// Solid colour with the label in the middle, with no border: a border in a terminal takes a
// whole cell, so a framed button turns into a box inside a box.
//
// The colours belong to the mouse: each variant lightens on hover and more when pressed, from
// the tokens of the design system.
// primary: brand fill with a dark label (--brand-solid / --brand-on-solid, never white on #8080FD).
// secondary: a raised fill.
// tinted: a brand tint with a light brand label and a cell on each side, the actions of a list or
// of a row, like + run, stop or remove: it looks like a button where a link would not.
// danger: like tinted, in the red of --danger, for what deletes, like remove.
// link: its label in --brand-text with no fill, to go somewhere, like back or close.
// url: a link to a web page, its URL as the label, in blue, underlined always, like a link of the web.
// The main action of a screen is primary, the rest secondary.
// The focus is a dashed box instead, in --brand-ring, inside a tall button, and a bar on each
// side of a button of one row, which has no room for a box; a link, a tinted or a danger one
// underlines its label. It shows
// once a key is pressed (see focus.js): a click gives the focus too, but does not show it.
const LOOKS = {
    primary: {
        idle: { bg: theme.brand.solid, fg: theme.brand.onSolid },
        hover: { bg: theme.brand.solidHover, fg: theme.brand.onSolid },
        active: { bg: theme.brand.solidActive, fg: theme.brand.onSolid },
    },
    secondary: {
        idle: { bg: palette.ink[700], fg: theme.text.primary },
        hover: { bg: palette.ink[600], fg: theme.text.primary },
        active: { bg: palette.ink[500], fg: theme.text.primary },
    },
    // On the orange update banner: the action and the compact × next to it.
    inverse: {
        idle: { bg: palette.black, fg: theme.highlight },
        hover: { bg: palette.ink[800], fg: theme.highlight },
        active: { bg: palette.ink[700], fg: theme.highlight },
    },
    dismiss: {
        idle: { bg: theme.highlight, fg: palette.black },
        hover: { bg: palette.ink[800], fg: theme.highlight },
        active: { bg: palette.black, fg: theme.highlight },
    },
    tinted: {
        idle: { bg: palette.brand[900], fg: palette.brand[200] },
        hover: { bg: palette.brand[800], fg: palette.brand[100] },
        active: { bg: palette.brand[700], fg: palette.brand[50] },
    },
    danger: {
        idle: { bg: theme.status.dangerBg, fg: theme.status.danger },
        hover: { bg: theme.status.dangerBgHover, fg: theme.status.danger },
        active: { bg: theme.status.dangerBgActive, fg: "#FFE0E6" },
    },
    link: {
        idle: { fg: theme.brand.text },
        hover: { fg: palette.brand[200] },
        active: { fg: palette.brand[100] },
    },
    // A blue, apart from the brand of the links, which lightens to mist.
    url: {
        idle: { fg: palette.blue },
        hover: { fg: palette.mist },
        active: { fg: palette.mist },
    },
}

// A button that takes focus with Tab / Shift+Tab and is pressed with Enter or Space,
// or with a click: it fires when the left button is released over it, like a native button.
// inert: it takes no focus, keys nor clicks, while something covers it, like a dialog.
// focusable: false for a button that takes clicks only, when a key does what it does.
// focused: for one that is not focusable, whether to show it as focused, for a component that
// keeps the focus for it and does what its keys would, like the Stop of DeviceList.
// grow: it takes the width of its parent, with the label in the middle.
// tall: three rows high instead of one, with the label in the middle row, for the main action of
// a panel; the whole of it takes the clicks.
// id: to give it the focus from outside, with focus(id) of useFocusManager.
// disabled: in the grey of what cannot be used, and pressing it does nothing; it keeps the focus,
// so that the focus stays where it was while it waits, like + build while a build runs.
export function Button({
    id: givenId,
    label,
    onPress,
    variant = "secondary",
    autoFocus = false,
    inert = false,
    focusable = true,
    focused,
    grow = false,
    tall = false,
    disabled = false,
}) {
    if (disabled) onPress = undefined
    const autoId = useId()
    const id = givenId ?? autoId
    const { isFocused } = useFocus({ autoFocus, id, isActive: !inert && focusable })
    const focusVisible = useFocusVisible()
    const showsFocus = (focused ?? isFocused) && focusVisible
    const { focus } = useFocusManager()
    const ref = useRef(null)
    const { width } = useBoxMetrics(ref)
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

        // Not when the click is on what is selected, which copies it (see Selectable).
        if (event.type === "down" && event.button === "left" && inside && !event.consumed) {
            pressedRef.current = true
            setPressed(true)
            if (focusable) focus(id)
        } else if (event.type === "up" && pressedRef.current) {
            pressedRef.current = false
            setPressed(false)
            if (inside) onPress?.()
        }
    })

    const look = disabled
        ? { ...LOOKS[variant].idle, fg: theme.text.disabled }
        : LOOKS[variant][pressed ? "active" : hovered ? "hover" : "idle"]
    if (variant === "link" || variant === "url") {
        // As wide as its label, also in a column, which would stretch it to its width.
        return (
            <Box ref={ref} flexShrink={0} alignSelf="flex-start">
                <Text color={look.fg} underline={variant === "url" || showsFocus} bold={variant === "url" && showsFocus}>
                    {label}
                </Text>
            </Box>
        )
    }
    if (variant === "tinted" || variant === "danger" || variant === "dismiss") {
        // As wide as its label and a cell on each side, also in a column.
        return (
            <Box ref={ref} flexShrink={0} alignSelf="flex-start" backgroundColor={look.bg}>
                <Text color={look.fg}>
                    {" "}
                    <Text underline={showsFocus}>{label}</Text>{" "}
                </Text>
            </Box>
        )
    }
    // --brand-ring is the brand itself, which does not show over the brand fill of a primary
    // button: there the focus takes the colour of the label.
    const ring = variant === "primary" || variant === "inverse" ? look.fg : theme.brand.ring
    const text = (
        <Text color={look.fg} bold={variant === "primary"}>
            {label}
        </Text>
    )

    if (tall) {
        // The box sits a column in from each side, so it reads as the focus of the button and
        // not as its edge.
        const edge = (left, right) => (showsFocus && width >= 4 ? ` ${left}${line(width - 4, true)}${right} ` : " ")
        return (
            <Box
                ref={ref}
                flexDirection="column"
                backgroundColor={look.bg}
                flexShrink={0}
                flexGrow={grow ? 1 : 0}
                minWidth={label.length + 6}
            >
                <Text color={ring}>{edge("┌", "┐")}</Text>
                <Box justifyContent="space-between">
                    <Text color={ring}>{showsFocus ? " │" : "  "}</Text>
                    {text}
                    <Text color={ring}>{showsFocus ? "│ " : "  "}</Text>
                </Box>
                <Text color={ring}>{edge("└", "┘")}</Text>
            </Box>
        )
    }
    return (
        <Box ref={ref} backgroundColor={look.bg} flexShrink={0} flexGrow={grow ? 1 : 0} justifyContent="space-between">
            <Text color={ring}>{showsFocus ? "│ " : "  "}</Text>
            {text}
            <Text color={ring}>{showsFocus ? " │" : "  "}</Text>
        </Box>
    )
}
