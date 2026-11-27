import { Fragment } from "react"
import { Box, Text } from "ink"
import { theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Rule } from "./Rule.jsx"

// A table like one of a web page, of rows of text in columns: their titles on top, in grey capitals,
// with a line under them, and then the groups, with a line between them. A group is something with
// rows of its own, like a project and its profiles: what it is goes in the first column, its lead,
// on the first row of the group only, and as many rows as it has under it, like a cell with rowspan;
// then its rows, each with Remove at the end; or, without rows, what it says in their place, empty;
// and under them its footer, like + Import. Under the groups, after a line, the footer of the table.
//
// columns: [{ title, width }], the first the lead. Each is as wide as its width and the gutter
// after it, and the last one gives up cells when the terminal is narrow, with Remove right after
// it, near what it removes, and not at the far end of a wide terminal.
// groups: [{ key, lead: [nodes, a row each], rows: [{ key, cells: [nodes], onRemove, removeId }],
// empty, footer }]. inert: the buttons take no clicks.
export function Table({ columns, groups, footer, inert }) {
    const [lead, ...rest] = columns
    return (
        <Box flexDirection="column">
            <Line lead={lead} columns={rest} last={rest.length - 1}>
                {[lead, ...rest].map((column) => (
                    <Text key={column.title} color={theme.text.tertiary} wrap="truncate-end">
                        {column.title.toUpperCase()}
                    </Text>
                ))}
            </Line>
            <Rule />
            {groups.map((group, index) => (
                <Fragment key={group.key}>
                    {index > 0 && <Rule />}
                    <Group group={group} lead={lead} columns={rest} inert={inert} />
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

// The cells between columns.
const GUTTER = 3

// A row of cells, the lead first, each as wide as its column.
function Line({ lead, columns, last, children }) {
    const [first, ...cells] = children
    return (
        <Box height={1}>
            <Cell column={lead}>{first}</Cell>
            {cells.map((cell, index) => (
                <Cell key={index} column={columns[index]} shrinks={index === last}>
                    {cell}
                </Cell>
            ))}
        </Box>
    )
}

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

// A group, with a row of air above it and under it, and its footer a row apart from its rows, or
// right under what it says without them.
function Group({ group, lead, columns, inert }) {
    return (
        <Box paddingY={1}>
            <Box
                width={lead.width + GUTTER}
                flexShrink={0}
                paddingRight={GUTTER}
                flexDirection="column"
                overflow="hidden"
            >
                {group.lead.map((node, index) => (
                    <Box key={index} height={1} overflow="hidden">
                        {node}
                    </Box>
                ))}
            </Box>
            <Box flexGrow={1} flexShrink={1} flexBasis={0} flexDirection="column" overflow="hidden">
                {group.rows.length > 0
                    ? group.rows.map((row) => (
                          <Box key={row.key} height={1}>
                              {row.cells.map((cell, index) => (
                                  <Cell
                                      key={index}
                                      column={columns[index]}
                                      shrinks={index === columns.length - 1}
                                  >
                                      {cell}
                                  </Cell>
                              ))}
                              {row.onRemove && (
                                  <Button
                                      id={row.removeId}
                                      label="Remove"
                                      variant="quiet"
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
        </Box>
    )
}
