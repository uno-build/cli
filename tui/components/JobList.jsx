import { useEffect, useId, useRef, useState } from "react"
import { Box, Text, measureElement, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { copyToClipboard } from "../clipboard.js"
import { useFocusVisible } from "../focus.js"
import { boxOf, isInside, useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { PathLink } from "./PathLink.jsx"
import { Rule } from "./Rule.jsx"

// What the mark before the status takes.
const MARK = 2
// Each item takes two rows, and a blank one before the next.
export const ROWS = 3
// What the list takes besides its items: its titles, the lines over and under them, with a blank row
// inside each.
export const LIST_CHROME = 1 + 2 + 2
const WHEEL_STEP = 1
// The background of the cells selected, as in Table.
const SELECTION = palette.brand[700]

// The columns that fit in width, with the one that has no width of its own at least as wide as its
// min: without the room, the columns of drops go, in their order.
function layoutOf(columns, drops, width) {
    // The padding of a row, its mark, and its columns.
    const widthOf = (shown) => 2 + MARK + shown.reduce((sum, column) => sum + (column.width ?? 0), 0)
    const min = columns.find((column) => !column.width)?.min ?? 0
    let shown = columns
    for (const name of drops) {
        if (width - widthOf(shown) >= min) break
        shown = shown.filter((column) => column.name !== name)
    }
    return { columns: shown }
}

// The items of a table, like the builds of BuildTable or what goes to the stores in SubmitTable,
// newest first, in rows that scroll, fits of them at a time, two rows each with a blank one between:
// the titles of the columns in grey capitals, then the items between two lines, and empty when there
// are none. The first row of an item has its mark and its status on the left, and its other columns
// on the right; the second, the file it made, as a link that shows it (see PathLink), with its size,
// or a text, and on its right its actions, which every item shows and takes clicks.
// The keys choose an item, for Tab to reach its actions: ↑ ↓ with the focus, from the newest, until
// another is chosen, which has the brand tint while the list or its actions have the focus and a key
// was pressed (see focus.js). The mouse chooses none, nor lightens the one under it, since every item
// shows its actions. Its focus, and that of the actions of the chosen item, are its own, kept here
// instead of in each button, like the Stop of DeviceList: Ink goes through what takes focus in the
// order it showed up, so a button that shows when another item is chosen would come last. With the
// focus, Enter or Space press the action. The actions of the others take clicks only. With no items
// it takes no focus. The wheel scrolls, and so do a click and a drag on the scrollbar on its right,
// like that of a log (see LogView), which shows once they do not fit; a drag over the cells selects them and copies them when
// the button is released, as Table does: a tab between the cells of a row, and a row a line, which
// the bar at the bottom says (see clipboard.js). The second row of an item is one cell under all the
// columns, which copies the whole path of the file it made.
// columns: { name, title, width, right }, the first being the status; the one without a width takes
// what the others leave, from its min to its max. drops: the names of the columns to leave out, in
// order, when that one would have less than its min.
// rowOf(item): { mark, cells, colors, bold, second }, cells and colors by the name of the column,
// bold the names of those in bold, and second { file, path, size } or { text, color }.
// actions: the names of the actions an item may have, in the order of Tab, "reveal" being the link
// of its file, and the name of a column the cell of that column as a button, a link to a web page
// by default, like the version of a build in its store (see Button, url), or another, like Submit in
// a column of its own. actionsOf(item): them by name, { label, onPress, disabled, variant }, a link
// unless variant says another look of Button, like tinted, or { onPress } for reveal; for a cell,
// its text is the label unless label says another.
// named: the title of the first column is the name of the table, for a screen with more than one,
// and the table has no line under its items, so that what parts it from the next is the room
// between them, not a grid of lines.
// id: of its focus, for the screen to give it. inert: no focus, keys nor clicks.
export function JobList({
    id: givenId,
    items,
    current,
    columns,
    drops = [],
    rowOf,
    actions: actionNames,
    actionsOf,
    empty,
    width,
    fits,
    onSelect,
    named = false,
    inert,
}) {
    const ownId = useId()
    const id = givenId ?? ownId
    const { focus } = useFocusManager()
    const { isFocused } = useFocus({ id, isActive: !inert && items.length > 0 })
    const focusVisible = useFocusVisible()
    const viewportRef = useRef(null)
    const scrollbarRef = useRef(null)
    const { height: scrollbarHeight } = useBoxMetrics(scrollbarRef)
    // Whether the scrollbar is dragged, which lightens its thumb.
    const [scrolling, setScrolling] = useState(false)
    const [offset, setOffset] = useState(0)
    const layout = layoutOf(columns, drops, width)
    const index_of = Object.fromEntries(columns.map((column, index) => [column.name, index]))
    const cells = useRef(new Map())
    const [selection, setSelection] = useState(null)
    const drag = useRef(null)

    // A new item moves the rows the selection was of.
    useEffect(() => setSelection(null), [items.length])

    const byName = current ? actionsOf(current) : {}
    // Those the chosen item has, in the order of Tab.
    const actions = actionNames.map((name) => byName[name]).filter(Boolean)
    // One focus for each action there can be, in order, after that of the list: always one for
    // each, so that the hooks are the same on every render.
    const slots = actionNames.map((_, index) =>
        useFocus({ id: `${id}:action:${index}`, isActive: !inert && index < actions.length }),
    )
    const focusedAction = slots.findIndex((slot) => slot.isFocused)
    // The focus of the keys in the table, on the list or on the actions of the chosen item.
    const showsFocus = (isFocused || focusedAction >= 0) && focusVisible

    // An action that goes away, like Cancel once a build ends, leaves its focus to the list.
    useEffect(() => {
        if (focusedAction >= actions.length) focus(id)
    }, [actions.length])

    const maxOffset = Math.max(0, items.length - fits)
    const top = Math.min(offset, maxOffset)
    const index = items.indexOf(current)

    const choose = (next) => {
        if (next < 0 || next >= items.length) return
        onSelect(items[next].key)
        if (next < top) setOffset(next)
        else if (next >= top + fits) setOffset(next - fits + 1)
    }

    useInput(
        (_input, key) => {
            if (key.upArrow) choose(index - 1)
            else if (key.downArrow) choose(index + 1)
        },
        { isActive: isFocused && !inert },
    )

    useInput(
        (input, key) => {
            const action = actions[focusedAction]
            if ((key.return || input === " ") && !action.disabled) action.onPress()
        },
        { isActive: focusedAction >= 0 && focusedAction < actions.length && !inert },
    )

    // The cell under the pointer, as { row, from, to, value } (see cellRef).
    const cellAt = ({ x, y }) => {
        for (const cell of cells.current.values()) {
            const box = measureElement(cell.node)
            if (x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height) return cell
        }
        return null
    }

    // Moves the items so that the thumb is under the pointer.
    const scrollToPointer = (pointerY) => {
        const bar = boxOf(scrollbarRef)
        if (!bar || bar.height < 2) return
        const ratio = Math.max(0, Math.min(1, (pointerY - bar.y) / (bar.height - 1)))
        setOffset(Math.round(ratio * maxOffset))
    }

    useMouse((event) => {
        if (inert) return
        if (scrolling) {
            if (event.type === "drag") scrollToPointer(event.y)
            else if (event.type === "up") setScrolling(false)
            return
        }
        if (event.type === "down" && event.button === "left" && maxOffset > 0 && isInside(scrollbarRef, event)) {
            setSelection(null)
            setScrolling(true)
            scrollToPointer(event.y)
        } else if (event.type === "down" && event.button === "left") {
            setSelection(null)
            const cell = cellAt(event)
            drag.current = cell && { anchor: cell, head: cell, moved: false }
        } else if (event.type === "drag" && drag.current) {
            const cell = cellAt(event)
            if (!cell) return
            drag.current = { ...drag.current, head: cell, moved: true }
            setSelection({ anchor: drag.current.anchor, head: cell })
        } else if (event.type === "up" && drag.current) {
            const { anchor, head, moved } = drag.current
            drag.current = null
            if (!moved) return
            const text = selectedText(cells.current, { anchor, head })
            if (!text) return
            copyToClipboard(text)
        } else if (isInside(viewportRef, event)) {
            if (event.type === "wheelUp") setOffset(Math.max(0, top - WHEEL_STEP))
            else if (event.type === "wheelDown") setOffset(Math.min(maxOffset, top + WHEEL_STEP))
        }
    })

    // The ref of a cell, which the selection knows by its row, two for each item, and the columns it
    // is under, from and to, by their place in columns; and what it copies.
    const cellRef = (key, cell) => (node) =>
        node ? cells.current.set(key, { ...cell, node }) : cells.current.delete(key)

    // Whether an action has the focus, which only those of the chosen item take.
    const focusedOn = (action) => Boolean(action) && actions.includes(action) && slots[actions.indexOf(action)].isFocused

    return (
        <Box flexShrink={1} flexDirection="column" overflow="hidden">
            {/* With the column of the scrollbar on its right, as the rows of the items have it. */}
            <Box flexShrink={0}>
                <Box flexGrow={1} flexDirection="column">
                    <Columns
                        layout={layout}
                        color={theme.text.tertiary}
                        cells={Object.fromEntries(columns.map((column) => [column.name, column.title]))}
                    />
                </Box>
                <Box width={1} flexShrink={0} />
            </Box>
            <Rule dashed={showsFocus} />
            {items.length === 0 ? (
                empty
            ) : (
                <Box ref={viewportRef} flexShrink={1} flexDirection="row" overflow="hidden">
                    <Box flexGrow={1} flexShrink={1} flexDirection="column" overflow="hidden" paddingY={1} gap={1}>
                        {items.slice(top, top + fits).map((item, shown) => {
                            const row = rowOf(item)
                            const isCurrent = item === current
                            const own = isCurrent ? byName : actionsOf(item)
                            // Its two rows in the grid of the selection.
                            const first = (top + shown) * 2
                            const second = { row: first + 1, from: 0, to: columns.length - 1, value: row.second.file ?? row.second.text }
                            return (
                                <Box
                                    key={item.key}
                                    flexDirection="column"
                                    flexShrink={0}
                                    backgroundColor={isCurrent && showsFocus ? palette.brand[950] : undefined}
                                >
                                    <Columns
                                        layout={layout}
                                        mark={row.mark}
                                        cells={row.cells}
                                        colors={row.colors}
                                        bold={row.bold}
                                        links={Object.fromEntries(
                                            columns.filter((column) => own[column.name]).map((column) => [column.name, own[column.name]]),
                                        )}
                                        focusedOn={focusedOn}
                                        inert={inert}
                                        select={{
                                            ref: (name, value) =>
                                                cellRef(`${item.key}:${name}`, {
                                                    row: first,
                                                    from: index_of[name],
                                                    to: index_of[name],
                                                    value,
                                                }),
                                            within: (name) =>
                                                within(selection, { row: first, from: index_of[name], to: index_of[name] }),
                                        }}
                                    />
                                    <Box height={1} paddingLeft={1 + MARK} paddingRight={1} overflow="hidden">
                                        <Box
                                            ref={cellRef(`${item.key}:second`, second)}
                                            flexShrink={1}
                                            minWidth={0}
                                            overflow="hidden"
                                            gap={2}
                                            backgroundColor={within(selection, second) ? SELECTION : undefined}
                                        >
                                            {row.second.path !== undefined ? (
                                                <>
                                                    <PathLink
                                                        label={row.second.path}
                                                        file={row.second.file}
                                                        focused={focusedOn(own.reveal)}
                                                        inert={inert}
                                                    />
                                                    {row.second.size && (
                                                        <Box flexShrink={0}>
                                                            <Text color={theme.text.tertiary}>{row.second.size}</Text>
                                                        </Box>
                                                    )}
                                                </>
                                            ) : (
                                                <Text color={row.second.color} wrap="truncate-end">
                                                    {row.second.text}
                                                </Text>
                                            )}
                                        </Box>
                                        <Box flexGrow={1} minWidth={2} />
                                        <Box flexShrink={0} gap={2}>
                                            {row.note && <Text color={row.note.color}>{row.note.text}</Text>}
                                            {actionNames
                                                .filter((name) => name !== "reveal" && !(name in index_of))
                                                .map(
                                                    (name) =>
                                                        own[name] && (
                                                            <Button
                                                                key={name}
                                                                label={own[name].label}
                                                                variant={own[name].variant ?? "link"}
                                                                focusable={false}
                                                                focused={focusedOn(own[name])}
                                                                disabled={own[name].disabled}
                                                                inert={inert}
                                                                onPress={own[name].onPress}
                                                            />
                                                        ),
                                                )}
                                        </Box>
                                    </Box>
                                </Box>
                            )
                        })}
                    </Box>
                    <Box ref={scrollbarRef} width={1} flexShrink={0} flexDirection="column">
                        <Scrollbar height={scrollbarHeight} top={top} fits={fits} total={items.length} active={scrolling} />
                    </Box>
                </Box>
            )}
            {!named && <Rule dashed={showsFocus} />}
        </Box>
    )
}

// The scrollbar of the items, as tall as height, once total of them do not fit, fits at a time from
// top: a line, with a thumb as long as the share of them in view, as that of a log (see LogView).
// The thumb is a cell painted with its background, not a glyph: heavy lines such as ┃ are missing
// from fonts like Monaco, which the terminal then takes from a font that does not line up.
function Scrollbar({ height, top, fits, total, active }) {
    if (!height || total <= fits) return null
    const thumbSize = Math.max(1, Math.round((height * fits) / total))
    const thumbStart = Math.round((top / (total - fits)) * (height - thumbSize))
    return Array.from({ length: height }, (_, i) =>
        i >= thumbStart && i < thumbStart + thumbSize ? (
            <Text key={i} backgroundColor={active ? theme.text.secondary : theme.text.tertiary}>
                {" "}
            </Text>
        ) : (
            <Text key={i} color={theme.border.strong}>
                │
            </Text>
        ),
    )
}

// Whether a cell, { row, from, to }, is in the selection, { anchor, head }: in its rows, and under
// one of its columns, which a cell under all of them, like the second row of an item, takes whole.
function within(selection, cell) {
    if (!selection) return false
    const { anchor, head } = selection
    return (
        cell.row >= Math.min(anchor.row, head.row) &&
        cell.row <= Math.max(anchor.row, head.row) &&
        cell.to >= Math.min(anchor.from, head.from) &&
        cell.from <= Math.max(anchor.to, head.to)
    )
}

// What the cells selected copy, as Table does: a row a line, its cells with a tab between them.
function selectedText(cells, selection) {
    const rows = new Map()
    for (const cell of cells.values()) {
        if (!within(selection, cell) || !cell.value) continue
        if (!rows.has(cell.row)) rows.set(cell.row, [])
        rows.get(cell.row).push(cell)
    }
    return [...rows.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, row]) =>
            row
                .sort((a, b) => a.from - b.from)
                .map((cell) => cell.value)
                .join("\t"),
        )
        .join("\n")
}

// A row of the columns that fit (see layoutOf), for the titles and for the first row of each item:
// the status on the left, and the rest on the right. The one without a width takes up to its max,
// and loses its end with less room. bold: the names of the cells in bold. links: the actions of the
// cells that are links to a web page, by their name, focused when focusedOn(action) says so. select: for the rows of
// items, ref(name, value), the ref of the text of a cell, which the selection knows it by, and
// within(name), whether it is selected, which gives it the background of the selection, as wide as
// its text.
function Columns({
    layout,
    mark = null,
    cells,
    colors = {},
    color,
    bold = [],
    links = {},
    focusedOn = () => false,
    inert = false,
    select = null,
}) {
    const text = (name) => (
        <Box
            ref={select?.ref(name, cells[name] === "—" ? null : cells[name])}
            flexShrink={1}
            minWidth={0}
            overflow="hidden"
            backgroundColor={select?.within(name) ? SELECTION : undefined}
        >
            {links[name] ? (
                <Button
                    label={links[name].label ?? cells[name]}
                    variant={links[name].variant ?? "url"}
                    focusable={false}
                    focused={focusedOn(links[name])}
                    disabled={links[name].disabled}
                    inert={inert}
                    onPress={links[name].onPress}
                />
            ) : (
                <Text color={colors[name] ?? color} bold={bold.includes(name)} wrap="truncate-end">
                    {cells[name]}
                </Text>
            )}
        </Box>
    )
    const [status, ...rest] = layout.columns
    return (
        <Box height={1} flexShrink={0} paddingX={1}>
            <Box width={MARK} flexShrink={0}>
                {mark}
            </Box>
            {/* As wide as its column, or as its text, which goes into the room in the middle when
                it is longer, like why a build cannot be submitted, and loses its end without it. */}
            <Box minWidth={status.width} flexShrink={1} paddingRight={2} overflow="hidden">
                {text(status.name)}
            </Box>
            <Box flexGrow={1} />
            {rest.map((column) =>
                column.width ? (
                    <Box
                        key={column.name}
                        width={column.width}
                        flexShrink={0}
                        justifyContent={column.right ? "flex-end" : "flex-start"}
                        paddingLeft={2}
                    >
                        {text(column.name)}
                    </Box>
                ) : (
                    <Box key={column.name} flexShrink={1} flexBasis={column.max} paddingLeft={2} overflow="hidden">
                        {text(column.name)}
                    </Box>
                ),
            )}
        </Box>
    )
}
