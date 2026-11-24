import { useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { ago } from "../recent.js"
import { palette, theme } from "../theme.js"
import { PathLabel } from "./PathLabel.jsx"

const NOT_FOUND = "not found"
// The columns the path keeps after the name of its project, which is cut to leave them.
const MIN_PATH = 12

// The rows of the list that are not projects: its title and a row under it.
export const RECENT_TITLE_ROWS = 2

// The projects opened before (see lib/projects.js), like the conversations of pine: under its title, a
// row each, with the name of the project in white and the path of its folder in grey, or the path
// alone, with the name of the folder in white, for a project without a name in its uno.config.json,
// when it was opened, in grey, and × to take it out of the list; a path that does not fit loses its
// start, and a name that leaves it no room is cut at the end. A click on a project opens
// it, and a click on × takes it out; the row under the pointer lightens. With focus (Tab), ↑ ↓
// choose a row, going round, from the first to the last and from the last to the first; the row
// takes › and the brand tint once a key is pressed (see focus.js), Enter opens it and Delete or
// Backspace take it out.
// A project whose folder is gone, or has no uno.config.json, shows as not found: it can only be
// taken out. rows: how many rows fit, the first ones. inert: no focus, keys nor clicks.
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
        if (event.type === "move") {
            const next = at(event)
            if (next?.path !== hovered?.path || next?.remove !== hovered?.remove) setHovered(next)
        } else if (event.type === "down" && event.button === "left") {
            const target = at(event)
            if (!target) return
            const project = shown.find((project) => project.path === target.path)
            setIndex(shown.indexOf(project))
            focus("recent")
            if (target.remove) onRemove(project.path)
            else open(project)
        }
    })

    const place = (refs, path) => (node) => (node ? refs.current.set(path, node) : refs.current.delete(path))
    // When each one was opened, or that it is not found, right-aligned in a column.
    const notes = shown.map((project) => (project.found ? ago(project.opened) : NOT_FOUND))
    const notesWidth = Math.max(0, ...notes.map((note) => note.length))
    // What the path leaves: ›, the note and × with their spaces, and a column at the end.
    const room = width - 2 - (notesWidth + 2) - 3 - 1
    return (
        <Box flexDirection="column" {...box}>
            <Box height={RECENT_TITLE_ROWS} flexShrink={0}>
                <Text color={theme.text.primary} bold>
                    Recent projects
                </Text>
            </Box>
            <Box ref={listRef} flexDirection="column">
                {shown.map((project, i) => {
                    const isSelected = showsFocus && i === selected
                    const isHovered = hovered?.path === project.path
                    return (
                        <Box
                            key={project.path}
                            ref={place(rowRefs, project.path)}
                            gap={1}
                            paddingRight={1}
                            backgroundColor={isSelected ? palette.brand[950] : isHovered ? theme.bg.raised : undefined}
                        >
                            <Text color={theme.brand.text}>{isSelected ? "›" : " "}</Text>
                            {project.name && (
                                <Box flexShrink={0} maxWidth={Math.max(1, room - 2 - MIN_PATH)}>
                                    <Text color={theme.text.primary} bold wrap="truncate-end">
                                        {project.name}
                                    </Text>
                                </Box>
                            )}
                            <Box flexGrow={1} flexShrink={1} marginLeft={project.name ? 1 : 0}>
                                <PathLabel
                                    path={project.path}
                                    width={project.name ? room - Math.min(project.name.length, Math.max(1, room - 2 - MIN_PATH)) - 2 : room}
                                    dim={!project.found}
                                    muted={Boolean(project.name)}
                                />
                            </Box>
                            <Box flexShrink={0} marginLeft={1}>
                                <Text color={theme.text.tertiary}>{notes[i].padStart(notesWidth)}</Text>
                            </Box>
                            <Box ref={place(removeRefs, project.path)} flexShrink={0} marginLeft={1}>
                                <Text color={isHovered && hovered.remove ? theme.status.danger : theme.text.tertiary}>×</Text>
                            </Box>
                        </Box>
                    )
                })}
            </Box>
        </Box>
    )
}
