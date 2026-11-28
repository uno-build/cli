import { Children, useId, useRef, useState } from "react"
import { Box, Text, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"

// A row of tabs, one row high, with a • between each two, in the grey of what is quiet. The space
// on the left keeps the label of the first in line with what is over it. Where the row does not
// fit, the spaces around each • go first, never the • itself.
export function Tabs({ children, ...box }) {
    const tabs = Children.toArray(children)
    return (
        <Box height={1} flexShrink={0} paddingLeft={1} paddingRight={2} {...box}>
            {tabs.flatMap((tab, index) =>
                index === 0
                    ? [tab]
                    : [
                          <Box key={`before-${index}`} width={1} flexShrink={1} />,
                          <Box key={`between-${index}`} flexShrink={0}>
                              <Text color={theme.text.disabled}>•</Text>
                          </Box>,
                          <Box key={`after-${index}`} width={1} flexShrink={1} />,
                          tab,
                      ],
            )}
        </Box>
    )
}

// A tab, in a row of Tabs: its label with a space on each side, and no background. The active one
// is bold, in the colour of the brand, the others are grey, and white under the pointer. A row has
// no room for the dashed box of the focus, so the focus underlines the label instead, once a key
// is pressed (see focus.js). A click selects it, and so do Enter and Space with focus (Tab).
// inert: it takes no focus, keys nor clicks.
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

    const color = disabled
        ? theme.text.disabled
        : active
          ? hovered
              ? palette.brand[300]
              : theme.brand.text
          : hovered
            ? theme.text.primary
            : theme.text.tertiary
    return (
        <Box ref={ref} flexShrink={0}>
            <Text color={color} bold={active && !disabled}>
                {" "}
                <Text underline={showsFocus}>{label}</Text>{" "}
            </Text>
        </Box>
    )
}
