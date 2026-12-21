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
    type Mouse,
    type Rect,
    type TextRow,
} from 'tui'
import { KIND_COLORS } from '../tui/events.js'
import { palette, theme } from '../tui/theme.js'
import type { LogLine, Target } from './project.ts'
import { style } from './styles.ts'

type Row = TextRow & { line: LogLine }
type Point = { line: LogLine; index: number }

// ScrollArea handles scrolling and focus. This part takes only text drags, so wheel
// reports still reach the viewport. Keep indices in the original (unwrapped) text.
export function createLog() {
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

    function selected(lines: LogLine[]) {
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

    function point(rect: Rect, mouse: Mouse): Point | undefined {
        const y = Math.max(0, Math.min(rect.rows - 1, mouse.y - rect.y))
        const row = rows[Math.min(offset + y, rows.length - 1)]
        if (!row) return
        return { line: row.line, index: textIndexAt(row.line.plain, row, mouse.x - rect.x) }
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
                    frame.focus('log-' + source)
                    selection = undefined
                    const start = point(rect, press)
                    if (!start) return true
                    capturePointer(
                        frame,
                        (event) => {
                            const mouse = event.mouse
                            if (!mouse || mouse.action !== 'drag') return false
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

    function draw(frame: Frame, rect: Rect, target: Target) {
        if (target.key !== source) {
            source = target.key
            dirty = true
            top = selection = undefined
        }
        const { lines } = target
        layout(lines, rect.columns - 1)
        const limit = Math.max(0, rows.length - rect.rows)
        offset = top ? Math.min(limit, Math.max(0, rows.indexOf(top))) : limit
        if (offset === limit) top = undefined
        const bounds = range(lines)
        ScrollArea.Root(
            frame,
            {
                id: 'log-' + source,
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
                    const body = viewport.rect
                    Area.Root(frame, { id: 'log-text' }, (area) => Area.Body(area, body))
                    if (!lines.length)
                        text(frame, body.x, body.y, 'No output yet.', frame.theme.muted, body)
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
                        drawRow(frame, body, body.y + i, row, from, to)
                    }
                }),
        )
    }
    return {
        draw,
        selected,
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
function drawRow(frame: Frame, rect: Rect, y: number, row: Row, from: number, to: number) {
    let x = rect.x
    let at = 0
    for (const piece of row.line.pieces) {
        let start = Math.max(at, row.start)
        at += piece.text.length
        const end = Math.min(row.end, at)
        while (start < end) {
            const marked = start >= from && start < to
            const next = Math.min(end, start < from ? from : marked ? to : end)
            const color = piece.href ? palette.blue : (piece.fg ?? KIND_COLORS[row.line.kind])
            x = text(
                frame,
                x,
                y,
                row.line.plain.slice(start, next),
                {
                    ...style(
                        marked ? theme.text.primary : color,
                        marked ? palette.brand[700] : theme.bg.page,
                    ),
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
