import { useRef, useState } from "react"
import { Box, Text } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { canReveal, reveal } from "../reveal.js"
import { palette, theme } from "../theme.js"

// A file as a link that shows it in the file manager of the system, selected in its folder (see
// reveal.js): its label underlined, in the blue of the links of the web (see the url Button), which
// lightens to mist under the pointer, and bold with the focus once a key was pressed (see focus.js).
// A click on it shows it, once released over it, like a Button; not a drag, which selects the cells
// it is in (see BuildTable and Table), nor a click while it is selected, which copies it. Where there is no desktop to show it on, like over SSH, it is
// only its label, in color.
// label: what it shows, the path of the file, or what the file is named after, like the name of an
// .ipa. focused: whether it has the focus, which the component it
// is in keeps: it takes none of its own. wrap: how its label loses what does not fit, truncate-start
// for a path, which keeps the name of the file.
export function PathLink({
    label,
    file,
    focused = false,
    inert = false,
    wrap = "truncate-start",
    color = theme.text.tertiary,
}) {
    const ref = useRef(null)
    const pressed = useRef(false)
    const [hovered, setHovered] = useState(false)
    const focusVisible = useFocusVisible()
    const link = canReveal()

    useMouse((event) => {
        if (inert || !link) {
            if (hovered) setHovered(false)
            return
        }
        const inside = isInside(ref, event)
        if (event.type === "move" || event.type === "drag") {
            if (event.type === "drag") pressed.current = false
            if (inside !== hovered) setHovered(inside)
        } else if (event.type === "down" && event.button === "left" && inside && !event.consumed) {
            pressed.current = true
        } else if (event.type === "up" && pressed.current) {
            pressed.current = false
            if (inside) reveal(file)
        }
    })

    return (
        <Box ref={ref} flexShrink={1} overflow="hidden">
            <Text
                color={link ? (hovered ? palette.mist : palette.blue) : color}
                underline={link}
                bold={link && focused && focusVisible}
                wrap={wrap}
            >
                {label}
            </Text>
        </Box>
    )
}
