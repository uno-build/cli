import { symbols } from '../lib/symbols.js'
import { widthOf, type Frame, type Rect } from 'tui'
import { theme } from '../lib/theme.js'
import { label, row, rule } from './Layout.ts'
import type { Selection } from './Selectable.ts'
import { createList } from './ScrollView.ts'
import { button, keyboardFocus } from './Button.ts'
import { spinner } from './Session.ts'

export interface TableAction {
    label: string
    press: () => void
    variant?: 'tinted' | 'danger' | 'link'
    disabled?: boolean
}

export interface RecordRow {
    key?: string
    cells: string[]
    detail: string
    status?: string
    mark?: { symbol: string; color: string }
    statusColor?: string
    compactStatus?: string
    detailColor?: string
    path?: string
    size?: string
    reveal?: () => void
    versionUrl?: string
    primary?: TableAction
    actions?: TableAction[]
}

// Status stays on the left. The other fields are right-grouped, with the
// optional fields dropped from the end as the terminal gets narrower.
export function createTable() {
    const list = createList()
    let selected = 0
    let selectedKey: string | undefined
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
            ? [15, 12, 9, 12]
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
        function fields(
            rect: Rect,
            cells: string[],
            bg: string,
            status = theme.text.secondary,
            versionUrl?: string,
            current = false,
            compactStatus?: string,
        ) {
            for (let i = 0; i < xs.length; i++) {
                const link = i === 1 ? versionUrl : undefined
                const right = headers[i] === 'BUILD'
                const x = right ? xs[i] + Math.max(0, widths[i] - 2 - widthOf(cells[i])) : xs[i]
                let end = i === 0 ? xs[1] - 2 : xs[i] + widths[i] - 2
                // If the short status still won't fit, use the whole first line.
                const short = i === 0 ? compactStatus : undefined
                const span = !!short && widthOf(short) > end - x
                if (span) end = rect.columns - 1
                const fg =
                    cells === headers
                        ? theme.text.tertiary
                        : !i
                          ? status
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
                    short && widthOf(cells[i]) > end - x ? short : cells[i],
                    link,
                    !!link && current,
                )
                if (span) break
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
        if (selectedKey)
            selected = Math.max(
                0,
                records.findIndex((record) => record.key === selectedKey),
            )
        selected = Math.min(selected, records.length - 1)
        const fits = Math.max(1, Math.floor((area.rows - top - (submit ? -1 : 3)) / 3))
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
                    selectedKey = records[i].key
                    selection.clear()
                },
                draw(rect, i, bg) {
                    const record = records[i]
                    const failed = record.status === 'failed'
                    const cancelled = record.status === 'stopped'
                    const busy = record.status === 'running' || record.status === 'stopping'
                    const color = busy
                        ? theme.highlight
                        : failed
                          ? theme.status.danger
                          : cancelled
                            ? theme.text.tertiary
                            : theme.text.secondary
                    label(
                        frame,
                        row(rect, 0, 1),
                        record.mark
                            ? record.mark.symbol || spinner(frame.time)
                            : busy
                              ? spinner(frame.time)
                              : failed
                                ? symbols.failure
                                : cancelled
                                  ? symbols.dot
                                  : symbols.success,
                        record.mark?.color ??
                            (busy || cancelled || failed ? color : theme.status.success),
                        bg,
                    )
                    fields(
                        rect,
                        record.cells,
                        bg,
                        record.statusColor ?? color,
                        record.versionUrl,
                        i === selected,
                        record.compactStatus,
                    )
                    if (record.primary) {
                        const { label, press, variant, disabled } = record.primary
                        button(
                            frame,
                            row(rect, 0, rect.columns - widthOf(label) - 4),
                            id + '-primary-' + (record.key ?? i),
                            label,
                            press,
                            variant,
                            { focusable: i === selected, disabled },
                        )
                    }
                    const actions = record.actions ?? []
                    const widths = actions.map((action) =>
                        Math.min(
                            widthOf(action.label) + (action.variant === 'link' ? 0 : 2),
                            Math.floor(rect.columns / 2),
                        ),
                    )
                    let x = rect.columns - 1 - widths.reduce((sum, w) => sum + w + 1, 0)
                    const detail = row(rect, 1, 3, x - 4)
                    const fg = failed
                        ? theme.status.danger
                        : busy
                          ? theme.text.secondary
                          : theme.text.tertiary
                    selection.cell(
                        frame,
                        detail,
                        record.path ?? record.detail,
                        record.detailColor ?? fg,
                        bg,
                        false,
                        record.path ?? record.detail,
                        record.reveal ? { reveal: record.reveal } : undefined,
                        !!record.reveal && i === selected,
                    )
                    if (record.path && record.size)
                        label(
                            frame,
                            row(detail, 0, widthOf(record.path)),
                            ' · ' + record.size,
                            theme.text.tertiary,
                            bg,
                        )
                    actions.forEach((action, index) => {
                        button(
                            frame,
                            row(rect, 1, x + 1, widths[index]),
                            id + '-action-' + i + '-' + index,
                            action.label,
                            action.press,
                            action.variant,
                            { focusable: i === selected, disabled: action.disabled },
                        )
                        x += widths[index] + 1
                    })
                },
            },
        )
        const end = top + size
        if (!submit && end + 2 < area.rows) rule(frame, row(area, end + 1), focused)
        return Math.min(end + 2, area.rows - 1)
    }
}
