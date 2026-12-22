import { capturePointer, text, truncate, widthOf, type Frame, type Rect } from 'tui'
import { palette, theme } from '../lib/theme.js'
import { openBrowser } from '../../lib/browser.js'
import { style } from '../theme.ts'
import { control } from './Button.ts'
import { inside } from './Layout.ts'

interface Cell {
    rect: Rect
    value: string
}

// A table copies whole cells, including the hidden end of a path. Coordinates
// refer to the current frame only. Scrolling or changing screens clears the grid.
export function createSelection(copy: (text: string) => void) {
    let cells: Cell[] = []
    let picked: Cell[] = []
    let screen = ''
    function clear() {
        picked = []
    }
    function copySelection() {
        const value = picked
            .map(
                ({ value, rect }, i) =>
                    (i === 0 ? '' : picked[i - 1].rect.y === rect.y ? '\t' : '\n') + value,
            )
            .join('')
        if (value) copy(value)
        clear()
    }
    function begin(key: string) {
        cells = []
        if (key !== screen) clear()
        screen = key
    }
    function cell(
        frame: Frame,
        rect: Rect,
        value: string,
        fg = theme.text.secondary,
        bg = theme.bg.page,
        bold = false,
        display = value,
        action?: (() => void) | string | { reveal: () => void },
        focusable = false,
    ) {
        if (!rect.rows || !rect.columns || !display) return
        const url = typeof action === 'string' ? action : undefined
        const external = typeof action === 'string' || typeof action === 'object'
        const activate =
            typeof action === 'string'
                ? () => openBrowser(action)
                : typeof action === 'object'
                  ? action.reveal
                  : action
        const shown = truncate(display, rect.columns)
        const area = { ...rect, columns: widthOf(shown) }
        const marked = picked.some(
            (c) => c.value === value && c.rect.x === area.x && c.rect.y === area.y,
        )
        cells.push({ rect: area, value })
        control(
            frame,
            area,
            {
                id: 'cell-' + cells.length,
                focusable,
                press: focusable ? activate : undefined,
                mouse({ mouse }) {
                    if (mouse?.action !== 'press' || mouse.button !== 'left') return false
                    if (marked) {
                        copySelection()
                        return true
                    }
                    clear()
                    capturePointer(
                        frame,
                        ({ mouse: end }) => {
                            if (end?.action === 'drag') {
                                const x = Math.min(mouse.x, end.x),
                                    y = Math.min(mouse.y, end.y)
                                const right = Math.max(mouse.x, end.x),
                                    bottom = Math.max(mouse.y, end.y)
                                picked = cells.filter(
                                    ({ rect: r }) =>
                                        r.x <= right &&
                                        r.x + r.columns > x &&
                                        r.y >= y &&
                                        r.y <= bottom,
                                )
                            } else if (
                                end?.action === 'release' &&
                                !picked.length &&
                                inside(area, end)
                            ) {
                                activate?.()
                            }
                            return true
                        },
                        { cancelOnEscape: true, onCancel: clear },
                    )
                    return Boolean(activate)
                },
            },
            ({ focused, hover }) => {
                const color = external
                    ? hover
                        ? palette.mist
                        : palette.blue
                    : hover && activate
                      ? palette.brand[200]
                      : fg
                const ink = marked
                    ? style(theme.text.primary, palette.brand[700], bold)
                    : style(color, bg, bold)
                text(
                    frame,
                    area.x,
                    area.y,
                    shown,
                    { ...ink, underline: focused || external, link: url },
                    area,
                )
            },
        )
    }
    return {
        begin,
        cell,
        copySelection,
        clear,
        get selecting() {
            return !!picked.length
        },
        outside(point: { x: number; y: number }) {
            if (!picked.some((c) => inside(c.rect, point))) clear()
        },
    }
}
export type Selection = ReturnType<typeof createSelection>
