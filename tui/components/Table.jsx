import { Fragment, useRef, useState } from "react"
import { Box, Text } from "ink"
import { isInside, useMouse } from "../mouse.js"
import { theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Rule } from "./Rule.jsx"
import { SelectableCell, SelectionGroup } from "./Selectable.jsx"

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
// Mouse: the row under the pointer is lighter; a drag over the cells selects them, like a spreadsheet does, and so the titles of the
// columns, the headers of the groups and what they say without rows, whole even when they show cut
// (see Selectable, a grid).
// inert: the buttons take no clicks, and nothing is selected.
export function Table({ columns, groups, footer, inert }) {
    return (
        <SelectionGroup grid inert={inert}>
            <Box flexDirection="column">
                <Box height={1}>
                    {columns.map((column, index) => (
                        <Cell key={column.title} column={column} shrinks={index === columns.length - 1}>
                            <Content cell={{ text: column.title.toUpperCase(), color: theme.text.tertiary }} />
                        </Cell>
                    ))}
                </Box>
                <Rule />
                {groups.map((group, index) => (
                    <Fragment key={group.key}>
                        {index > 0 && <Rule />}
                        <Group group={group} columns={columns} inert={inert} />
                    </Fragment>
                ))}
                {footer && (
                    <>
                        {groups.length > 0 && <Rule />}
                        <Box marginTop={1}>{footer}</Box>
                    </>
                )}
            </Box>
        </SelectionGroup>
    )
}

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

// The content of a cell, as wide as what it shows, on the brand colour while it is selected (see
// SelectableCell). grow: it takes the width left, like the last cell of a header.
function Content({ cell, grow = false }) {
    return (
        <SelectableCell
            value={cell.value ?? cell.text}
            flexShrink={1}
            flexGrow={grow ? 1 : 0}
            minWidth={0}
            overflow="hidden"
        >
            {cell.node ?? (
                <Text color={cell.color ?? theme.text.secondary} bold={cell.bold} wrap="truncate-end">
                    {cell.text}
                </Text>
            )}
        </SelectableCell>
    )
}

// A group, with a row of air above it and under it: its header, and a row of air under it, its rows,
// and its footer a row apart from its rows, or right under what it says without them.
function Group({ group, columns, inert }) {
    return (
        <Box paddingY={1} flexDirection="column" overflow="hidden">
            {group.header && (
                <Box height={1} gap={2} marginBottom={1} overflow="hidden">
                    {group.header.map((cell, index) => (
                        <Content key={index} cell={cell} grow={index === group.header.length - 1} />
                    ))}
                </Box>
            )}
            {group.rows.length > 0
                ? group.rows.map((row) => (
                      <Row key={row.key} inert={inert}>
                          {row.cells.map((cell, column) => (
                              <Cell key={column} column={columns[column]} shrinks={column === columns.length - 1}>
                                  <Content cell={cell} />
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
                      </Row>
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

// A row of a group, lighter while the pointer is over it, as in the tables of the builds (see JobList).
function Row({ inert, children }) {
    const ref = useRef(null)
    const [hovered, setHovered] = useState(false)
    useMouse((event) => {
        if (inert) {
            if (hovered) setHovered(false)
            return
        }
        if (event.type !== "move") return
        const inside = isInside(ref, event)
        if (inside !== hovered) setHovered(inside)
    })
    return (
        <Box ref={ref} height={1} backgroundColor={hovered ? theme.bg.raised : undefined}>
            {children}
        </Box>
    )
}
