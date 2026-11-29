import { useRef, useState } from "react"
import { basename } from "node:path"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { ago } from "../recent.js"
import { palette, theme } from "../theme.js"
import { PathLabel } from "./PathLabel.jsx"
import { Rule } from "./Rule.jsx"
import { Selectable, SelectableCell } from "./Selectable.jsx"

const NOT_FOUND = "Not found: its folder is gone, or has no uno.config.json."

// The rows of the list that are not projects: its title and a row under it.
export const RECENT_TITLE_ROWS = 2

// The rows of a list of that many projects: two each, with a line between them, under the title.
export const recentListHeight = (count) => RECENT_TITLE_ROWS + (count > 0 ? count * 3 - 1 : 0)

// How many projects fit in rows.
export const recentListFits = (rows) => Math.max(0, Math.floor((rows - RECENT_TITLE_ROWS + 1) / 3))

// The projects opened before (see lib/projects.js), like the list of credentials: under its
// title, two rows each, with a line between them: the name of the project in white, or that of its
// folder for one without a name in its uno.config.json, the path of its folder in orange, and × to
// take it out of the list; then when it was opened, in grey. A path that does not fit loses its
// start, and a name that leaves it no room is cut at the end. A click on a project opens it, and a
// click on × takes it out, once released over what it went down on, so that a drag selects what they
// say instead (see Selectable), the whole path when it takes it; the project under the pointer
// lightens. With focus (Tab), ↑ ↓ choose
// one, going round, from the first to the last and from the last to the first; it takes › and the
// brand tint once a key is pressed (see focus.js), Enter opens it and Delete or Backspace take it
// out.
// A project whose folder is gone, or has no uno.config.json, shows as not found: it can only be
// taken out. rows: how many projects fit, the first ones. inert: no focus, keys nor clicks.
// projects: [{ path, opened, found, name }].
export function RecentList({ projects, rows = projects.length, onOpen, onRemove, inert = false, ...box }) {
    const { isFocused } = useFocus({ id: "recent", isActive: !inert })
    const focusVisible = useFocusVisible()
    const showsFocus = isFocused && focusVisible
    const { focus } = useFocusManager()
    const listRef = useRef(null)
    const { width } = useBoxMetrics(listRef)
    const rowRefs = useRef(new Map())
    const removeRefs = useRef(new Map())
    const [index, setIndex] = useState(0)
    const [hovered, setHovered] = useState(null)
    // What the button went down on, { path, remove }, until it is released, or a drag selects.
    const pressed = useRef(null)

    const shown = projects.slice(0, rows)
    const selected = Math.min(index, shown.length - 1)
    const open = (project) => project.found && onOpen(project.path)

    useInput(
        (_input, key) => {
            if (key.upArrow) setIndex((selected - 1 + shown.length) % shown.length)
            else if (key.downArrow) setIndex((selected + 1) % shown.length)
            else if (key.return) open(shown[selected])
            else if (key.delete || key.backspace) onRemove(shown[selected].path)
        },
        { isActive: isFocused && !inert && shown.length > 0 },
    )

    // Which row is under the pointer, and whether it is on its ×.
    const at = (event) => {
        for (const project of shown) {
            if (isInside({ current: rowRefs.current.get(project.path) }, event))
                return { path: project.path, remove: isInside({ current: removeRefs.current.get(project.path) }, event) }
        }
        return null
    }

    useMouse((event) => {
        if (inert) {
            if (hovered) setHovered(null)
            return
        }
        if (event.type === "move" || event.type === "drag") {
            if (event.type === "drag") pressed.current = null
            const next = at(event)
            if (next?.path !== hovered?.path || next?.remove !== hovered?.remove) setHovered(next)
        } else if (event.type === "down" && event.button === "left") {
            // Not on what is selected, which the click copies (see Selectable).
            pressed.current = event.consumed ? null : at(event)
        } else if (event.type === "up" && pressed.current) {
            const target = at(event)
            const down = pressed.current
            pressed.current = null
            if (target?.path !== down.path || target.remove !== down.remove) return
            const project = shown.find((project) => project.path === target.path)
            setIndex(shown.indexOf(project))
            focus("recent")
            if (target.remove) onRemove(project.path)
            else open(project)
        }
    })

    const place = (refs, path) => (node) => (node ? refs.current.set(path, node) : refs.current.delete(path))
    return (
        <Box flexDirection="column" {...box}>
            <Box height={RECENT_TITLE_ROWS} flexShrink={0}>
                <Selectable inert={inert} lines={[{ text: "Recent projects", color: theme.text.tertiary, bold: true }]} />
            </Box>
            <Box ref={listRef} flexDirection="column">
                {shown.map((project, i) => {
                    const isSelected = showsFocus && i === selected
                    const isHovered = hovered?.path === project.path
                    const name = project.name ?? basename(project.path)
                    const opened = project.found ? `Opened ${ago(project.opened)}` : NOT_FOUND
                    // What the name leaves on its row: ›, when it was opened, × and their spaces.
                    const nameWidth = Math.max(1, width - 2 - 2 - opened.length - 1 - 2)
                    return [
                        i > 0 && <Rule key={`rule-${project.path}`} />,
                        <Box
                            key={project.path}
                            ref={place(rowRefs, project.path)}
                            flexDirection="column"
                            paddingRight={1}
                            backgroundColor={isSelected ? palette.brand[950] : isHovered ? theme.bg.raised : undefined}
                        >
                            <Box gap={1}>
                                <Text color={theme.brand.text}>{isSelected ? "›" : " "}</Text>
                                <Box flexGrow={1} flexShrink={1} width={nameWidth}>
                                    <Selectable
                                        inert={inert}
                                        lines={[{ text: name, color: project.found ? theme.highlight : theme.text.disabled, bold: true }]}
                                    />
                                </Box>
                                <Box flexShrink={0}>
                                    <Selectable
                                        inert={inert}
                                        lines={[{ text: opened, color: project.found ? theme.text.tertiary : theme.status.warning }]}
                                    />
                                </Box>
                                <Box ref={place(removeRefs, project.path)} flexShrink={0}>
                                    <Text color={isHovered && hovered.remove ? theme.status.danger : theme.text.tertiary}>×</Text>
                                </Box>
                            </Box>
                            <Box marginLeft={2}>
                                <SelectableCell value={project.path} inert={inert}>
                                    <PathLabel path={project.path} width={Math.max(0, width - 2 - 1)} dim={!project.found} muted color={project.found ? theme.text.primary : undefined} />
                                </SelectableCell>
                            </Box>
                        </Box>,
                    ]
                })}
            </Box>
        </Box>
    )
}
