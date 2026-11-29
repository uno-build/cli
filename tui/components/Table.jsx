import { Fragment, useRef, useState } from "react"
import { Box, Text, measureElement } from "ink"
import { copyToClipboard } from "../clipboard.js"
import { useMouse } from "../mouse.js"
import { palette, theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Rule } from "./Rule.jsx"

// A table like one of a web page, of rows of text in columns: their titles on top, in grey capitals,
// with a line under them, and then the groups, with a line between them. A group is something with
// rows of its own, like a project and its profiles: what it is goes on a row of its own on top, its
// header, across the columns, which leaves them the whole width, and a row of air under it; then its
// rows, each with Export and Remove at the end, buttons like + Import, Remove in red; or, without
// rows, what it says in their place, empty; and under them its footer, like + Import. Under the
// groups, after a line, the footer of the table.
//
// columns: [{ title, width }]. Each is as wide as its width and the gutter after it, and the last one
// gives up cells when the terminal is narrow, with Export and Remove right after it, near what they
// act on, and not at the far end of a wide terminal, and never cut.
// groups: [{ key, header: [cells, two columns apart], rows: [{ key, cells, onExport, exportId,
// onRemove, removeId }], empty, footer }], without a header for a list of rows alone, where a cell is
// { text, color, bold }, or { node } to show something else, and value, what it copies when it is
// not its text. The last cell of the header takes what the others leave.
//
// Mouse: a drag over the cells selects them, from the one it starts in to the one under the pointer,
// like a spreadsheet does, and copies them when the button is released, whole even when they show
// cut, a tab between the cells of a row and a row a line, which the bar at the bottom says (see
// clipboard.js). The terminal cannot select while the TUI takes the mouse. A click lets the selection go.
// inert: the buttons take no clicks, and nothing is selected.
export function Table({ columns, groups, footer, inert }) {
    const cells = useRef(new Map())
    const [selection, setSelection] = useState(null)
    const drag = useRef(null)

    // The cell under the pointer, as { row, column, value }.
    const cellAt = ({ x, y }) => {
        for (const cell of cells.current.values()) {
            const box = measureElement(cell.node)
            if (x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height) return cell
        }
        return null
    }

    useMouse((event) => {
        if (inert) return
        if (event.type === "down" && event.button === "left") {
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
        }
    })

    // Each cell, by where it is in the grid of the table, which the groups follow one another in.
    let top = 0
    const placed = groups.map((group) => {
        const at = top
        top += (group.header ? 1 : 0) + Math.max(group.rows.length, 1)
        return { group, top: at }
    })
    const selectable = { cells: cells.current, selection }

    return (
        <Box flexDirection="column">
            <Box height={1}>
                {columns.map((column, index) => (
                    <Cell key={column.title} column={column} shrinks={index === columns.length - 1}>
                        <Text color={theme.text.tertiary} wrap="truncate-end">
                            {column.title.toUpperCase()}
                        </Text>
                    </Cell>
                ))}
            </Box>
            <Rule />
            {placed.map(({ group, top }, index) => (
                <Fragment key={group.key}>
                    {index > 0 && <Rule />}
                    <Group
                        group={group}
                        top={top}
                        columns={columns}
                        inert={inert}
                        selectable={selectable}
                    />
                </Fragment>
            ))}
            {footer && (
                <>
                    {groups.length > 0 && <Rule />}
                    <Box marginTop={1}>{footer}</Box>
                </>
            )}
        </Box>
    )
}

// What the cells selected copy: a row a line, its cells with a tab between them.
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
                .sort((a, b) => a.column - b.column)
                .map((cell) => cell.value)
                .join("\t"),
        )
        .join("\n")
}

const within = (selection, { row, column }) =>
    Boolean(selection) &&
    row >= Math.min(selection.anchor.row, selection.head.row) &&
    row <= Math.max(selection.anchor.row, selection.head.row) &&
    column >= Math.min(selection.anchor.column, selection.head.column) &&
    column <= Math.max(selection.anchor.column, selection.head.column)

// The cells between columns.
const GUTTER = 3

function Cell({ column, shrinks = false, children }) {
    return (
        <Box
            flexBasis={column.width + GUTTER}
            flexShrink={shrinks ? 1 : 0}
            minWidth={0}
            paddingRight={GUTTER}
            overflow="hidden"
        >
            {children}
        </Box>
    )
}

// The content of a cell, as wide as what it shows, which the table knows by where it is, to select
// it: on the brand colour while it is selected. grow: it takes the width left, like the last cell of
// a header.
function Content({ cell, row, column, selectable, grow = false }) {
    const id = `${row}:${column}`
    const value = cell.value ?? cell.text
    return (
        <Box
            ref={(node) =>
                node
                    ? selectable.cells.set(id, { node, row, column, value })
                    : selectable.cells.delete(id)
            }
            flexShrink={1}
            flexGrow={grow ? 1 : 0}
            minWidth={0}
            overflow="hidden"
            backgroundColor={within(selectable.selection, { row, column }) ? palette.brand[700] : undefined}
        >
            {cell.node ?? (
                <Text color={cell.color ?? theme.text.secondary} bold={cell.bold} wrap="truncate-end">
                    {cell.text}
                </Text>
            )}
        </Box>
    )
}

// A group, with a row of air above it and under it: its header, and a row of air under it, its rows,
// and its footer a row apart from its rows, or right under what it says without them. top: the row of
// the grid of the table it starts at.
function Group({ group, top, columns, inert, selectable }) {
    const first = top + (group.header ? 1 : 0)
    return (
        <Box paddingY={1} flexDirection="column" overflow="hidden">
            {group.header && (
                <Box height={1} gap={2} marginBottom={1} overflow="hidden">
                    {group.header.map((cell, index) => (
                        <Content
                            key={index}
                            cell={cell}
                            row={top}
                            column={index}
                            selectable={selectable}
                            grow={index === group.header.length - 1}
                        />
                    ))}
                </Box>
            )}
            {group.rows.length > 0
                ? group.rows.map((row, index) => (
                      <Box key={row.key} height={1}>
                          {row.cells.map((cell, column) => (
                              <Cell key={column} column={columns[column]} shrinks={column === columns.length - 1}>
                                  <Content cell={cell} row={first + index} column={column} selectable={selectable} />
                              </Cell>
                          ))}
                          {row.onExport && (
                              <Box flexShrink={0} marginRight={row.onRemove ? 1 : 0}>
                                  <Button
                                      id={row.exportId}
                                      label="Export"
                                      variant="tinted"
                                      inert={inert}
                                      onPress={row.onExport}
                                  />
                              </Box>
                          )}
                          {row.onRemove && (
                              <Button
                                  id={row.removeId}
                                  label="Remove"
                                  variant="danger"
                                  inert={inert}
                                  onPress={row.onRemove}
                              />
                          )}
                      </Box>
                  ))
                : group.empty && (
                      <Box height={1} overflow="hidden">
                          {group.empty}
                      </Box>
                  )}
            {group.footer && (
                <Box marginTop={group.rows.length > 0 ? 1 : 0} gap={2}>
                    {group.footer}
                </Box>
            )}
        </Box>
    )
}
