import { symbols } from '../lib/symbols.js'
import { Tabs, text, truncate, widthOf, type Frame, type Rect } from 'tui'
import { palette, theme } from '../lib/theme.js'
import { style } from '../theme.ts'
import { content, inside, label, row } from './Layout.ts'
import { keyboardFocus } from './Button.ts'

export function tabs<T extends string>(
    frame: Frame,
    area: Rect,
    id: string,
    items: readonly { value: T; label: string }[],
    value: T,
    change: (next: T) => void,
    compact = false,
) {
    const total = items.reduce((sum, item) => sum + widthOf(item.label) + 2, 0)
    const gap = total + (items.length - 1) * 3 <= area.columns - 2 ? 3 : 1
    const remaining = area.columns - 2 - gap * (items.length - 1)
    // Reduce the longest labels first so that every tab remains reachable.
    const sizes = items.map((item) => widthOf(item.label) + 2)
    while (sizes.reduce((sum, n) => sum + n, 0) > remaining && Math.max(...sizes) > 3) {
        sizes[sizes.indexOf(Math.max(...sizes))]--
    }
    Tabs.Root(frame, { id, items, value, onValueChange: (next) => change(next as T) }, (root) =>
        Tabs.List(root, row(area), (list) => {
            let x = 1
            items.forEach((item, i) => {
                if (i) {
                    label(frame, row(area, 0, x + Math.floor(gap / 2), 1), symbols.dot, theme.text.disabled)
                    x += gap
                }
                const rect = row(area, 0, x, sizes[i])
                Tabs.Item(
                    list,
                    rect,
                    () => {
                        const active = value === item.value
                        const hover = inside(rect, frame.pointer)
                        const fg = active
                            ? hover
                                ? palette.brand[300]
                                : theme.brand.text
                            : hover
                              ? theme.text.primary
                              : theme.text.tertiary
                        text(
                            frame,
                            rect.x + 1,
                            rect.y,
                            truncate(item.label, rect.columns - 2),
                            {
                                ...style(fg, theme.bg.page, active),
                                underline: active && list.focused && keyboardFocus(frame),
                            },
                            rect,
                        )
                    },
                    item,
                )
                x += sizes[i]
            })
        }),
    )
    if (compact) return { ...area, y: area.y + 1, rows: area.rows - 1 }
    return content(frame, area)
}
