import { capturePointer, createListNavigation, paint, type Frame, type Key, type Rect } from 'tui'
import { palette, theme } from '../../tui/theme.js'
import { style } from '../theme.ts'
import { control } from './Button.ts'
import { inside, row } from './Layout.ts'

// Lists share keyboard navigation, wheel scrolling and clipping. A device, a
// recent project or a build takes two lines, a command just one.
export function createList() {
    let first = 0
    let lastIndex = -1
    let lastRows = 0
    return function drawList(
        frame: Frame,
        rect: Rect,
        options: {
            id: string
            count: number
            index: number
            choose: (index: number) => void
            activate?: (index: number) => void
            onScroll?: () => void
            keys?: (key: Key) => boolean
            height?: number
            loop?: boolean
            autoFocus?: boolean
            raised?: boolean
            // Group titles and separators occupy space but aren't navigation targets.
            skip?: (index: number) => boolean
            highlightOnFocus?: boolean
            draw: (rect: Rect, index: number, bg: string, focused: boolean) => void
        },
    ) {
        const { id, count, index, choose, activate, height = 1, raised = false } = options
        if (!count || !rect.rows) return
        const fits = Math.max(
            1,
            Math.floor((rect.rows + height - 1) / (height === 1 ? 1 : height + 1)),
        )
        const step = height === 1 ? 1 : height + 1
        const limit = Math.max(0, count - fits)
        if (index !== lastIndex || lastRows !== fits)
            first = Math.max(index - fits + 1, Math.min(first, index))
        first = Math.min(limit, Math.max(0, first))
        lastIndex = index
        lastRows = fits
        const nav = createListNavigation({ loop: options.loop ?? true, page: fits })
        control(
            frame,
            rect,
            {
                id,
                autoFocus: options.autoFocus,
                keys(key) {
                    if (options.keys?.(key)) return true
                    const next = nav.moveIndex(count, index, key, options.skip)
                    if (next !== null) {
                        choose(next)
                        return true
                    }
                    if (key.name === 'enter' && activate) {
                        activate(index)
                        return true
                    }
                    return false
                },
                mouse({ mouse }) {
                    if (!mouse) return false
                    if (mouse.action === 'scroll-up' || mouse.action === 'scroll-down') {
                        const amount = step === 1 ? 3 : 1
                        const next = Math.max(
                            0,
                            Math.min(
                                limit,
                                first + (mouse.action === 'scroll-up' ? -amount : amount),
                            ),
                        )
                        if (next !== first) options.onScroll?.()
                        first = next
                        return true
                    }
                    if (mouse.action !== 'press' || mouse.button !== 'left') return false
                    const y = mouse.y - rect.y
                    const next = first + Math.floor(y / step)
                    if (
                        y % step < height &&
                        next < Math.min(first + fits, count) &&
                        !options.skip?.(next)
                    ) {
                        choose(next)
                        if (activate) {
                            const item = { ...row(rect, y - (y % step)), rows: height }
                            capturePointer(
                                frame,
                                ({ mouse: end }) => {
                                    if (end?.action === 'release' && inside(item, end))
                                        activate(next)
                                    return true
                                },
                                { cancelOnEscape: true },
                            )
                        }
                    }
                    return true
                },
            },
            ({ focused }) => {
                for (let i = first; i < Math.min(count, first + fits); i++) {
                    const y = (i - first) * step
                    const item = { ...row(rect, y), rows: Math.min(height, rect.rows - y) }
                    const chosen = i === index
                    let bg = raised ? theme.bg.raised : theme.bg.page
                    if (chosen && focused) bg = palette.brand[raised ? 900 : 950]
                    else if (chosen && !activate && !options.highlightOnFocus)
                        bg = raised ? palette.ink[600] : theme.bg.overlay
                    else if (!options.skip?.(i) && inside(item, frame.pointer))
                        bg = raised ? theme.bg.overlay : theme.bg.raised
                    paint(frame, item, style(theme.text.primary, bg))
                    options.draw(item, i, bg, chosen && focused)
                }
            },
        )
    }
}
