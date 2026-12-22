import { symbols } from '../lib/symbols.js'
import {
    clusterAt,
    clusterEnd,
    clusterWidth,
    inset,
    split,
    text,
    truncate,
    widthOf,
    type Frame,
    type Rect,
} from 'tui'
import { theme } from '../lib/theme.js'
import { tildePath } from '../lib/paths.js'
import { style } from '../theme.ts'

export function row(area: Rect, y = 0, x = 0, columns = area.columns - x): Rect {
    return {
        x: area.x + x,
        y: area.y + y,
        columns: Math.max(0, Math.min(columns, area.columns - x)),
        rows: y >= 0 && y < area.rows ? 1 : 0,
    }
}

export function label(
    frame: Frame,
    rect: Rect,
    value: string,
    fg = theme.text.secondary,
    bg = theme.bg.page,
    bold = false,
) {
    if (rect.columns > 0 && rect.rows > 0)
        text(frame, rect.x, rect.y, truncate(value, rect.columns), style(fg, bg, bold), rect)
}

export function centered(area: Rect, y: number, value: string) {
    return row(area, y, Math.max(0, Math.round((area.columns - widthOf(value)) / 2)))
}

export function rule(frame: Frame, rect: Rect, dashed = false, bg = theme.bg.page) {
    const line = dashed
        ? '─ '.repeat(Math.ceil(rect.columns / 2)).slice(0, rect.columns)
        : '─'.repeat(rect.columns)
    label(frame, rect, line, dashed ? theme.brand.ring : theme.border.default, bg)
}

export function panes(frame: Frame, area: Rect, width: number, bg = theme.bg.page) {
    const [left, divider, right] = split(area, 'columns', [width, 1, -1], 2)
    for (let y = 0; y < divider.rows; y++)
        label(frame, row(divider, y), '│', theme.border.default, bg)
    return [left, right]
}

export function pathLabel(path: string, columns: number) {
    const value = tildePath(path)
    let width = widthOf(value)
    if (width <= columns) return value
    let at = 0
    while (width + symbols.pending.length > columns && at < value.length) {
        const cluster = clusterAt(value, at)
        width -= clusterWidth(cluster)
        at = clusterEnd(cluster)
    }
    return symbols.pending.slice(0, Math.max(0, columns)) + value.slice(at)
}

export function content(frame: Frame, area: Rect) {
    rule(frame, inset(row(area, 1), [0, 1]))
    return split(area, 'rows', [2, -1])[1]
}

export function inside(rect: Rect, { x, y }: { x: number; y: number }) {
    return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows
}
