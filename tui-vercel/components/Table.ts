import { widthOf, type Frame, type Rect } from 'tui'
import { theme } from '../../tui/theme.js'
import { label, row, rule } from './Layout.ts'
import type { Selection } from './Selectable.ts'
import { createList } from './ScrollView.ts'
import { button, keyboardFocus } from './Button.ts'

export interface RecordRow {
    cells: string[]
    detail: string
    failed?: boolean
    action?: { label: string; press: () => void }
}

// Status stays on the left. The other fields are right-grouped, with the
// optional fields dropped from the end as the terminal gets narrower.
export function createTable() {
    const list = createList()
    let selected = 0
    return (
        frame: Frame,
        area: Rect,
        selection: Selection,
        records: RecordRow[],
        submit = false,
    ) => {
        const headers = submit
            ? ['STATUS', 'VERSION', 'BUILD', '']
            : ['STATUS', 'PLATFORM', 'TYPE', 'CREATED', 'VERSION', 'BUILD']
        const widths = submit
            ? [15, 14, 9, 14]
            : headers.map((title, i) =>
                  i === 0
                      ? 15
                      : 4 +
                        Math.max(widthOf(title), ...records.map((item) => widthOf(item.cells[i]))),
              )
        let space = area.columns - 2
        while (!submit && widths.length > 3 && widths.reduce((a, b) => a + b, 4) > area.columns)
            widths.pop()
        if (!submit) widths[2] = Math.min(widths[2], area.columns - widths[0] - widths[1] - 4)
        const xs = widths.map(() => 0)
        for (let i = widths.length - 1; i > 0; i--) {
            space -= widths[i]
            xs[i] = space + 2
        }
        xs[0] = 3
        function fields(rect: Rect, cells: string[], bg: string, failed = false) {
            for (let i = 0; i < xs.length; i++) {
                const right = headers[i] === 'BUILD'
                const x = right ? xs[i] + Math.max(0, widths[i] - 2 - widthOf(cells[i])) : xs[i]
                const end = i === 0 ? xs[1] - 2 : xs[i] + widths[i] - 2
                const fg =
                    cells === headers
                        ? theme.text.tertiary
                        : failed && !i
                          ? theme.status.danger
                          : i === 1
                            ? theme.text.primary
                            : theme.text.secondary
                selection.cell(
                    frame,
                    row(rect, 0, x, end - x),
                    cells[i],
                    fg,
                    bg,
                    cells !== headers && i === 1,
                )
            }
        }
        const id = submit ? 'submit-table' : 'build-table'
        const focused = keyboardFocus(frame) && frame.focused === id + '/body'
        const top = area.rows < 5 ? 0 : area.rows < 8 ? 2 : 3
        if (top || !records.length) {
            fields(row(area), headers, theme.bg.page)
            rule(frame, row(area, 1), focused)
        }
        if (!records.length) return 2
        selected = Math.min(selected, records.length - 1)
        const fits = Math.max(1, Math.floor((area.rows - top - (submit ? 0 : 3)) / 3))
        const size = Math.min(fits, records.length) * 3 - 1
        list(
            frame,
            { ...area, y: area.y + top, rows: size },
            {
                id,
                index: selected,
                count: records.length,
                height: 2,
                loop: false,
                onScroll: selection.clear,
                choose(i) {
                    selected = i
                    selection.clear()
                },
                draw(rect, i, bg) {
                    const record = records[i]
                    label(
                        frame,
                        row(rect, 0, 1),
                        record.failed ? '✖' : '✔',
                        record.failed ? theme.status.danger : theme.status.success,
                        bg,
                    )
                    fields(rect, record.cells, bg, record.failed)
                    const action = record.action
                    const room = action ? widthOf(action.label) + 4 : 0
                    selection.cell(
                        frame,
                        row(rect, 1, 3, rect.columns - 3 - room),
                        record.detail,
                        record.failed ? theme.status.danger : theme.text.tertiary,
                        bg,
                    )
                    if (action)
                        button(
                            frame,
                            row(rect, 1, rect.columns - room + 1),
                            id + '-action-' + i,
                            action.label,
                            action.press,
                            'tinted',
                            { focusable: i === selected },
                        )
                },
            },
        )
        const end = top + size
        if (!submit && end + 2 < area.rows) rule(frame, row(area, end + 1), focused)
        return Math.min(end + 2, area.rows - 1)
    }
}
