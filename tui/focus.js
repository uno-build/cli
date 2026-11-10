// Whether the focus shows, like :focus-visible on the web: once a key is pressed, the component
// with focus shows it, so that Tab can be followed; after a click it does not, since the pointer
// already says where one is, and a button that keeps a colour after a click looks broken.
// It starts hidden, so that the button that takes the focus when the TUI opens looks like the
// others until a key is pressed.
import { useEffect, useState } from "react"
import { useInput } from "ink"
import { useMouse } from "./mouse.js"

let visible = false
const listeners = new Set()

function setVisible(value) {
    if (visible === value) return
    visible = value
    for (const listener of listeners) listener(value)
}

// Once, at the top of the app: it watches the keys and the clicks.
export function FocusVisibility() {
    useInput(() => setVisible(true))
    useMouse((event) => {
        if (event.type === "down") setVisible(false)
    })
    return null
}

// For a component that draws its focus, which shows it when isFocused && useFocusVisible(),
// with the hook called on every render, like any other.
export function useFocusVisible() {
    const [value, setValue] = useState(visible)
    useEffect(() => {
        listeners.add(setValue)
        setValue(visible)
        return () => listeners.delete(setValue)
    }, [])
    return value
}
