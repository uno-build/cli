import {
    capturePointer,
    clusterAt,
    clusterEnd,
    definePrimitive,
    ScrollArea,
    text,
    textIndexAt,
    wrapTextRows,
    type Frame,
    type Rect,
    type TextRow,
} from 'tui'
import { KIND_COLORS } from '../../tui/events.js'
import { palette, theme } from '../../tui/theme.js'
import { openBrowser } from '../../lib/browser.js'
import { inputMode, keyboardFocus } from './Button.ts'
import { inside, label, rule, row } from './Layout.ts'
import type { LogLine } from '../state/project.ts'
import { style } from '../theme.ts'

type Row = TextRow & { line: LogLine }
type Point = { line: LogLine; index: number }

// ScrollArea handles scrolling and focus. This part takes only text drags, so wheel
// reports still reach the viewport. Keep indices in the original (unwrapped) text.
export function createLog(copy: (value: string) => void) {
    let lines: LogLine[] = []
    let id = ''
    let viewport: Rect | undefined
    let bar: Rect
    let limit = 0
    let source = ''
    let width = 0
    let dirty = true
    let rows: Row[] = []
    let cache = new WeakMap<LogLine, { plain: string; rows: Row[] }>()
    let top: Row | undefined
    let offset = 0
    let selection: [Point, Point] | undefined

    function layout(lines: LogLine[], columns: number) {
        if (!dirty && columns === width) return
        if (width !== columns) cache = new WeakMap()
        width = columns
        dirty = false
        rows = []
        for (const line of lines) {
            // Runner mutates earlier step lines in place when a build step finishes.
            let entry = cache.get(line)
            if (entry?.plain !== line.plain) {
                entry = {
                    plain: line.plain,
                    rows: wrapTextRows(line.plain, width).map((r) => ({ ...r, line })),
                }
                cache.set(line, entry)
            }
            for (const row of entry.rows) rows.push(row)
        }
        // The 5,000-line window can evict rows even if its length hasn't changed.
        const anchor = top
        if (anchor) {
            const index = rows.findLastIndex(
                (r) => r.line === anchor.line && r.start <= anchor.start,
            )
            top = rows[Math.max(0, index)]
        }
        if (selection?.some((p) => !lines.includes(p.line))) selection = undefined
    }

    function range(lines: LogLine[]) {
        if (!selection) return
        const [a, b] = selection.map((p) => ({ row: lines.indexOf(p.line), index: p.index }))
        if (a.row < 0 || b.row < 0) return
        const [start, end] =
            a.row < b.row || (a.row === b.row && a.index <= b.index) ? [a, b] : [b, a]
        const last = lines[end.row].plain
        if (end.index < last.length) end.index = clusterEnd(clusterAt(last, end.index))
        return { start, end }
    }

    function selected() {
        const bounds = range(lines)
        if (!bounds) return ''
        const { start, end } = bounds
        return lines
            .slice(start.row, end.row + 1)
            .map(({ plain }, i) =>
                plain.slice(
                    i === 0 ? start.index : 0,
                    i + start.row === end.row ? end.index : undefined,
                ),
            )
            .join('\n')
    }

    function point(rect: Rect, mouse: { x: number; y: number }): Point | undefined {
        const y = Math.max(0, Math.min(rect.rows - 1, mouse.y - rect.y))
        const row = rows[Math.min(offset + y, rows.length - 1)]
        if (!row) return
        return { line: row.line, index: textIndexAt(row.line.plain, row, mouse.x - rect.x) }
    }

    // Empty space after a wrapped line must not activate a link on the next row.
    function linkAt(rect: Rect, mouse: { x: number; y: number }) {
        if (!inside(rect, mouse) || inside(bar, mouse)) return
        const row = rows[offset + mouse.y - rect.y]
        if (!row) return
        const index = textIndexAt(row.line.plain, row, mouse.x - rect.x)
        if (index >= row.end) return
        let start = 0
        for (const piece of row.line.pieces) {
            start += piece.text.length
            if (start > index && piece.href) return { line: row.line, href: piece.href }
            if (start > index) return
        }
    }

    function copySelection() {
        const value = selected()
        if (value) copy(value)
        selection = undefined
    }

    const Area = definePrimitive({
        name: 'log-selection',
        state: () => ({}),
        api: () => ({}),
        slots: (slot, Root) => ({
            Root,
            Body: slot('body', {
                mouse(key, { rect, frame }) {
                    const press = key.mouse
                    if (press?.action !== 'press' || press.button !== 'left') return false
                    inputMode(frame, false)
                    frame.focus(id)
                    if (limit && inside(bar, press)) {
                        const scroll = (y: number) => {
                            const at = Math.round(((y - bar.y) * limit) / Math.max(1, bar.rows - 1))
                            top = at >= limit ? undefined : rows[Math.max(0, at)]
                        }
                        scroll(press.y)
                        capturePointer(frame, ({ mouse }) => {
                            if (mouse) scroll(mouse.y)
                            return true
                        })
                        return true
                    }
                    const start = point(rect, press)
                    if (!start) return true
                    const bounds = range(lines)
                    const n = lines.indexOf(start.line)
                    if (
                        bounds &&
                        n >= bounds.start.row &&
                        n <= bounds.end.row &&
                        (n > bounds.start.row || start.index >= bounds.start.index) &&
                        (n < bounds.end.row || start.index < bounds.end.index)
                    ) {
                        copySelection()
                        return true
                    }
                    selection = undefined
                    const link = linkAt(rect, press)
                    capturePointer(
                        frame,
                        (event) => {
                            const mouse = event.mouse
                            if (!mouse) return false
                            if (
                                mouse.action === 'release' &&
                                !selection &&
                                link &&
                                /^https?:\/\//i.test(link.href) &&
                                inside(rect, mouse)
                            ) {
                                const end = linkAt(rect, mouse)
                                if (end?.line === link.line && end.href === link.href)
                                    openBrowser(link.href)
                            }
                            if (mouse.action !== 'drag') return true
                            // Extend the selection by a row when dragging past either edge.
                            if (mouse.y < rect.y || mouse.y >= rect.y + rect.rows) {
                                const delta = mouse.y < rect.y ? -1 : 1
                                offset = Math.max(0, Math.min(limit, offset + delta))
                                top = offset === limit ? undefined : rows[offset]
                            }
                            const end = point(rect, mouse)
                            if (end) selection = [start, end]
                            frame.redraw()
                            return true
                        },
                        {
                            cancelOnEscape: true,
                            onCancel: () => {
                                selection = undefined
                            },
                        },
                    )
                    return true
                },
            }),
        }),
    })

    function draw(
        frame: Frame,
        area: Rect,
        target: { key: string; lines: LogLine[] },
        opts: {
            raised?: boolean
            header: (rect: Rect) => void
            empty?: (rect: Rect) => void
        },
    ) {
        const bg = opts.raised ? theme.bg.raised : theme.bg.page
        id = opts.raised ? 'session-log' : 'log-' + target.key
        const rect = { ...area, y: area.y + 2, rows: Math.max(0, area.rows - 2) }
        if (rect.rows === 0) return
        viewport = rect
        bar = { ...rect, x: rect.x + rect.columns - 1, columns: 1 }
        if (target.key !== source) {
            source = target.key
            dirty = true
            top = selection = undefined
        }
        lines = target.lines
        layout(lines, rect.columns - 1)
        limit = Math.max(0, rows.length - rect.rows)
        offset = top ? Math.min(limit, Math.max(0, rows.indexOf(top))) : limit
        if (offset === limit) top = undefined
        const bounds = range(lines)
        opts.header(row(area))
        rule(frame, row(area, 1), keyboardFocus(frame) && frame.focused === id + '/viewport', bg)
        ScrollArea.Root(
            frame,
            {
                id,
                scrollbar: false,
                label: 'Output',
                total: rows.length,
                offset,
                defaultOffset: offset,
                stickToEnd: true,
                onOffsetChange(value) {
                    top = value < limit ? rows[value] : undefined
                },
            },
            (root) =>
                ScrollArea.Viewport(root, rect, (viewport) => {
                    const body = { ...viewport.rect, columns: viewport.rect.columns - 1 }
                    if (!lines.length) {
                        opts.empty?.(body)
                        return
                    }
                    Area.Root(frame, { id: id + '-text' }, (area) => Area.Body(area, rect))
                    if (limit) {
                        const size = Math.max(1, Math.round((bar.rows * bar.rows) / rows.length))
                        const at = Math.round(((bar.rows - size) * offset) / limit)
                        for (let i = 0; i < bar.rows; i++) {
                            const thumb = i >= at && i < at + size
                            label(
                                frame,
                                row(bar, i),
                                thumb ? ' ' : '│',
                                theme.border.strong,
                                thumb ? theme.text.tertiary : bg,
                            )
                        }
                    }
                    const hover = linkAt(body, frame.pointer)
                    for (let i = 0; i < body.rows && offset + i < rows.length; i++) {
                        const row = rows[offset + i]
                        const n = bounds ? lines.indexOf(row.line) : -1
                        const from =
                            !bounds || n < bounds.start.row
                                ? Infinity
                                : n === bounds.start.row
                                  ? bounds.start.index
                                  : 0
                        const to =
                            !bounds || n > bounds.end.row
                                ? 0
                                : n === bounds.end.row
                                  ? bounds.end.index
                                  : Infinity
                        drawRow(
                            frame,
                            body,
                            body.y + i,
                            row,
                            from,
                            to,
                            bg,
                            hover?.line === row.line ? hover.href : undefined,
                        )
                    }
                }),
        )
    }
    return {
        draw,
        copySelection,
        outside(point: { x: number; y: number }) {
            if (!viewport || !inside(viewport, point)) selection = undefined
        },
        invalidate() {
            dirty = true
        },
        clear() {
            selection = undefined
        },
        get following() {
            return !top
        },
        get selecting() {
            return Boolean(selection)
        },
    }
}

// Split a styled piece at the selection boundaries, retaining its color and URL.
function drawRow(
    frame: Frame,
    rect: Rect,
    y: number,
    row: Row,
    from: number,
    to: number,
    bg: string,
    hover?: string,
) {
    let x = rect.x
    let at = 0
    for (const piece of row.line.pieces) {
        let start = Math.max(at, row.start)
        at += piece.text.length
        const end = Math.min(row.end, at)
        while (start < end) {
            const marked = start >= from && start < to
            const next = Math.min(end, start < from ? from : marked ? to : end)
            const color = piece.href
                ? piece.href === hover
                    ? palette.mist
                    : palette.blue
                : (piece.fg ?? KIND_COLORS[row.line.kind])
            x = text(
                frame,
                x,
                y,
                row.line.plain.slice(start, next),
                {
                    ...style(marked ? theme.text.primary : color, marked ? palette.brand[700] : bg),
                    bold: piece.bold,
                    underline: Boolean(piece.href),
                    link: piece.href,
                },
                rect,
            )
            start = next
        }
        if (at >= row.end) break
    }
}
