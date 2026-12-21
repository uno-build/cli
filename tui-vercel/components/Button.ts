import {
    capturePointer,
    definePrimitive,
    paint,
    text,
    truncate,
    widthOf,
    type Frame,
    type Key,
    type Rect,
    type PrimitiveContext,
    type RootProps,
} from 'tui'
import { palette, theme } from '../../tui/theme.js'
import { style } from '../theme.ts'
import { inside } from './Layout.ts'

// A click activates on release over the same control. Capture also receives a
// release outside the control, so dragging away always cancels a press.
interface ControlProps extends RootProps {
    press?: () => void
    keys?: (key: Key) => boolean
    mouse?: (key: Key) => boolean
}
const Control = definePrimitive({
    name: 'uno-control',
    state: (_: PrimitiveContext<ControlProps>) => ({ down: false }),
    api: () => ({}),
    slots: (slot, Root) => ({
        Root,
        Body: slot('body', {
            focusable: true,
            keys(key, { props }) {
                if (props.keys?.(key)) return true
                if (
                    !props.press ||
                    !key.alone ||
                    key.alt ||
                    key.ctrl ||
                    !(key.name === 'enter' || key.text === ' ')
                )
                    return false
                props.press()
                return true
            },
            mouse(key, { frame, rect, state, props }) {
                if (key.mouse?.action === 'press') inputMode(frame, false)
                if (props.mouse?.(key)) return true
                if (key.mouse?.action === 'move') return true
                if (!props.press || key.mouse?.action !== 'press' || key.mouse.button !== 'left')
                    return false
                state.down = true
                capturePointer(
                    frame,
                    ({ mouse }) => {
                        if (!mouse) return false
                        state.down = mouse.action !== 'release' && inside(rect, mouse)
                        if (mouse.action === 'release' && inside(rect, mouse)) props.press?.()
                        return true
                    },
                    {
                        cancelOnEscape: true,
                        onCancel: () => {
                            state.down = false
                        },
                    },
                )
                return true
            },
        }),
    }),
})

type Appearance = { focused: boolean; hover: boolean; down: boolean }
export function control(
    frame: Frame,
    area: Rect,
    props: ControlProps,
    draw: (state: Appearance) => void,
) {
    if (area.columns <= 0 || area.rows <= 0) return
    Control.Root(frame, props, (root) =>
        Control.Body(root, area, (part) =>
            draw({
                focused: part.focused && keyboardFocus(frame),
                hover: !props.disabled && inside(area, frame.pointer),
                down: part.state.down,
            }),
        ),
    )
}

// Keep input modality local to a terminal, including when several test apps exist.
const keyboard = new WeakSet<Frame>()
export function keyboardFocus(frame: Frame) {
    return keyboard.has(frame)
}
export function inputMode(frame: Frame, keys: boolean) {
    if (keys) keyboard.add(frame)
    else keyboard.delete(frame)
}

const looks = {
    tinted: [
        [palette.brand[200], palette.brand[900]],
        [palette.brand[100], palette.brand[800]],
        [palette.brand[50], palette.brand[700]],
    ],
    danger: [
        [theme.status.danger, theme.status.dangerBg],
        [theme.status.danger, theme.status.dangerBgHover],
        ['#FFE0E6', theme.status.dangerBgActive],
    ],
    primary: [theme.brand.solid, theme.brand.solidHover, theme.brand.solidActive].map((bg) => [
        theme.brand.onSolid,
        bg,
    ]),
    secondary: [palette.ink[700], palette.ink[600], palette.ink[500]].map((bg) => [
        theme.text.primary,
        bg,
    ]),
    inverse: [palette.black, palette.ink[800], palette.ink[700]].map((bg) => [theme.highlight, bg]),
    dismiss: [
        [palette.black, theme.highlight],
        [theme.highlight, palette.ink[800]],
        [theme.highlight, palette.black],
    ],
    link: [theme.brand.text, palette.brand[200], palette.brand[100]].map((fg) => [
        fg,
        theme.bg.page,
    ]),
}

export function button(
    frame: Frame,
    rect: Rect,
    id: string,
    name: string,
    press: () => void,
    variant: keyof typeof looks = 'tinted',
    props: RootProps = {},
) {
    const wide = ['primary', 'secondary', 'inverse'].includes(variant)
    const area = {
        ...rect,
        columns: Math.min(rect.columns, widthOf(name) + (wide ? 4 : variant === 'link' ? 0 : 2)),
    }
    control(frame, area, { id, label: name, press, ...props }, ({ focused, hover, down }) => {
        const [fg, bg] = looks[variant][props.disabled ? 0 : down ? 2 : hover ? 1 : 0]
        const color = props.disabled ? theme.text.disabled : fg
        paint(frame, area, style(color, bg))
        const shown = truncate(name, area.columns)
        const x = area.x + Math.floor((area.columns - widthOf(shown)) / 2)
        text(
            frame,
            x,
            area.y,
            shown,
            { ...style(color, bg, variant === 'primary'), underline: focused && !wide },
            area,
        )
        if (wide && focused) {
            for (const edge of [area.x, area.x + area.columns - 1])
                text(
                    frame,
                    edge,
                    area.y,
                    '│',
                    style(variant === 'secondary' ? theme.brand.ring : color, bg),
                )
        }
    })
}
