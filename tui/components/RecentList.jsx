import { useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { basename } from "node:path"
import { useFocusVisible } from "../focus.js"
import { isInside, useMouse } from "../mouse.js"
import { tildePath } from "../paths.js"
import { palette, theme } from "../theme.js"
import { Frame } from "./Frame.jsx"

const NOT_FOUND = "not found"

// The path in `room` columns, as its folder and its name: one that does not fit loses its start,
// to an ellipsis, and the name stays whole while it can.
function fitPath(path, name, room) {
    if (room < 2) return ["", ""]
    if (path.length <= room) return [path.slice(0, -name.length), name]
    const shown = "…" + path.slice(path.length - (room - 1))
    if (shown.length - name.length >= 1) return [shown.slice(0, -name.length), name]
    return ["…", name.slice(name.length - (room - 1))]
}

// The projects opened before (see recent.js), in a Frame, three rows each on a raised background,
// the text in the middle one, with a row of the page between them: the path of the folder, with its name in white, and × to take it
// out of the list; a path that does not fit loses its start. A click on a project opens it, and a
// click on ×
// takes it out; the row under the pointer lightens. With focus (Tab), which dashes the frame, ↑ ↓
// choose a row, which takes the brand tint, Enter opens it and Delete or Backspace take it out.
// A project whose folder is gone, or has no uno.config.json, shows as not found: it can only be
// taken out. rows: how many rows fit, the first ones. inert: no focus, keys nor clicks.
// projects: [{ path, found }].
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
            if (key.upArrow) setIndex(Math.max(0, selected - 1))
            else if (key.downArrow) setIndex(Math.min(shown.length - 1, selected + 1))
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
    return (
        <Frame title="RECENT" dashed={showsFocus} {...box}>
            <Box ref={listRef} flexDirection="column" gap={1}>
                {shown.map((project, i) => {
                    const isSelected = showsFocus && i === selected
                    const isHovered = hovered?.path === project.path
                    // What the padding, ×, "not found" and the gaps leave.
                    const room = width - 2 - 1 - 2 - (project.found ? 0 : NOT_FOUND.length + 2)
                    const [folder, name] = fitPath(tildePath(project.path), basename(project.path), room)
                    return (
                        <Box
                            key={project.path}
                            ref={place(rowRefs, project.path)}
                            paddingX={1}
                            paddingY={1}
                            gap={2}
                            backgroundColor={isSelected ? palette.brand[950] : isHovered ? palette.ink[700] : theme.bg.raised}
                        >
                            <Box flexGrow={1} flexShrink={1}>
                                <Text wrap="truncate">
                                    <Text color={project.found ? theme.text.tertiary : theme.text.disabled}>{folder}</Text>
                                    <Text color={project.found ? theme.text.primary : theme.text.disabled} bold>
                                        {name}
                                    </Text>
                                </Text>
                            </Box>
                            {!project.found && <Text color={theme.text.tertiary}>{NOT_FOUND}</Text>}
                            <Box ref={place(removeRefs, project.path)} flexShrink={0}>
                                <Text color={isHovered && hovered.remove ? theme.status.danger : theme.text.tertiary}>×</Text>
                            </Box>
                        </Box>
                    )
                })}
            </Box>
        </Frame>
    )
}
