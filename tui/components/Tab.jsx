import { useId, useRef, useState } from "react"
import { Box, Text, useFocus, useFocusManager, useInput } from "ink"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"

// A tab of the header, like ▣ Local: a symbol and a label, three rows high with the label in the
// middle, and a line on its right that parts it from the next one. The active one has the brand
// tint; the others lighten on hover and focus. A click selects it, and so do Enter and Space with
// focus (Tab). inert: it takes no focus, keys nor clicks.
export function Tab({ symbol, label, active, onSelect, inert = false }) {
    const id = useId()
    const { isFocused } = useFocus({ id, isActive: !inert })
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
        if (inert) return
        const inside = isInside(ref, event)
        if (event.type === "move") setHovered(inside)
        if (event.type === "down" && event.button === "left" && inside) {
            focus(id)
            onSelect()
        }
    })

    const lit = isFocused || hovered
    const background = active ? (lit ? palette.brand[900] : palette.brand[950]) : lit ? palette.ink[800] : undefined
    return (
        <Box
            ref={ref}
            paddingX={3}
            paddingY={1}
            backgroundColor={background}
            borderStyle="single"
            borderTop={false}
            borderBottom={false}
            borderLeft={false}
            borderColor={theme.border.default}
            borderBackgroundColor={theme.bg.page}
        >
            <Text>
                <Text color={active ? theme.brand.text : theme.text.tertiary}>{symbol}</Text>
                <Text color={active ? theme.text.primary : theme.text.secondary} bold={active}>
                    {" "}
                    {label}
                </Text>
            </Text>
        </Box>
    )
}
