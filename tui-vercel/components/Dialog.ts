import {
    Dialog,
    Input,
    Listbox,
    center,
    inset,
    split,
    widthOf,
    type Frame,
    type Key,
    type Rect,
} from 'tui'
import { palette, theme } from '../../tui/theme.js'
import { style } from '../theme.ts'
import { label, row } from './Layout.ts'

export function dialog(
    frame: Frame,
    opts: {
        id: string
        title: string
        note: string
        hint: string
        height: number
        cancel: () => void
        keys?: (key: Key) => boolean
    },
    body: (area: Rect) => void,
) {
    const rect = center(
        frame.rect,
        Math.min(76, frame.rect.columns - 6),
        Math.min(frame.rect.rows, opts.height + 8),
    )
    const bg = theme.bg.raised
    Dialog.Root(
        frame,
        {
            id: opts.id,
            open: true,
            label: opts.title,
            glyphs: { border: 'single' },
            style: style(theme.text.secondary, bg),
            theme: { border: style(theme.border.strong, bg) },
            onOpenChange(open) {
                if (!open) opts.cancel()
            },
            keys: opts.keys,
        },
        (root) =>
            Dialog.Content(root, rect, (part) => {
                const area = inset(part.rect, [1, 2])
                const [header, , content, , footer] = split(area, 'rows', [1, 1, -1, 1, 1])
                label(frame, header, opts.title, theme.text.primary, bg, true)
                label(
                    frame,
                    row(
                        header,
                        0,
                        Math.max(widthOf(opts.title) + 2, header.columns - widthOf(opts.note)),
                    ),
                    opts.note,
                    theme.text.tertiary,
                    bg,
                )
                body(content)
                label(frame, footer, opts.hint, theme.text.tertiary, bg)
            }),
    )
}

export interface Choice {
    value: string
    label: string
    hint?: string
}
export function question(
    frame: Frame,
    opts: {
        id: string
        title: string
        note: string
        badge: string
        gutter: number
        description: string
        answers?: [string, string][]
        initial?: string
        draft?: string
        onEdit?: (value: string) => void
        items?: Choice[]
        error?: string
        onAnswer: (value: string) => void
        cancel: () => void
    },
) {
    const { items, initial, answers = [] } = opts
    const hint =
        (items
            ? 'Enter choose'
            : initial
              ? 'Enter accept · Tab edit the default'
              : 'Enter accept') +
        ' · Esc ' +
        (answers.length ? 'back' : 'close')
    let editDefault: (() => void) | undefined
    dialog(
        frame,
        {
            ...opts,
            hint,
            height:
                answers.length * 2 +
                1 +
                (items ? Math.min(items.length, 8) : 1) +
                (opts.error ? 1 : 0),
            keys(key) {
                if (key.name !== 'tab' || !editDefault) return false
                editDefault()
                return true
            },
        },
        (area) => {
            const offset = opts.gutter + 4
            const bg = theme.bg.raised
            const visible = Math.min(
                answers.length,
                Math.max(0, Math.floor((area.rows - 2 - (opts.error ? 1 : 0)) / 2)),
            )
            for (let i = 0; i < visible; i++) {
                const [badge, value] = answers[answers.length - visible + i]
                label(
                    frame,
                    row(area, i * 2, 1),
                    badge.padStart(opts.gutter),
                    theme.text.tertiary,
                    bg,
                )
                label(frame, row(area, i * 2, offset), value, theme.text.secondary, bg)
            }
            const y = visible * 2
            label(
                frame,
                row(area, y, 1),
                opts.badge.padStart(opts.gutter),
                theme.brand.text,
                bg,
                true,
            )
            label(frame, row(area, y, offset), opts.description, theme.text.primary, bg, true)
            const field = {
                ...row(area, y + 1, offset),
                rows: area.rows - y - 1 - (opts.error ? 1 : 0),
            }
            if (opts.error)
                label(frame, row(area, area.rows - 1, offset), opts.error, theme.status.danger, bg)
            const id = opts.id + '-' + opts.badge
            if (items) {
                Listbox.Root(
                    frame,
                    {
                        id,
                        label: opts.description,
                        autoFocus: true,
                        items: items.map((item) => ({
                            value: item.value,
                            label: item.label + (item.hint ? ' ' + item.hint : ''),
                        })),
                        spacing: { padding: 2 },
                        wheelAsArrows: true,
                        defaultHighlighted: opts.draft ?? initial,
                        onHighlight: opts.onEdit,
                        onValueChange: opts.onAnswer,
                        style: style(theme.text.secondary, bg),
                        theme: { highlight: style(theme.text.primary, palette.brand[950], true) },
                        glyphs: { check: '' },
                    },
                    (root) => {
                        Listbox.Content(root, field)
                        const index =
                            items.findIndex((item) => item.value === root.api.current()) -
                            root.state.offset
                        if (index >= 0 && index < field.rows)
                            label(
                                frame,
                                row(field, index, 0, 1),
                                '›',
                                theme.brand.text,
                                palette.brand[950],
                            )
                    },
                )
            } else {
                Input.Root(
                    frame,
                    {
                        id,
                        label: opts.description,
                        autoFocus: true,
                        placeholder: initial,
                        defaultValue: opts.draft,
                        onValueChange: opts.onEdit,
                        onSubmit(value) {
                            opts.onAnswer(value.trim() || initial || '')
                            frame.redraw()
                        },
                        style: style(theme.text.primary, bg),
                    },
                    (root) => {
                        editDefault = () => {
                            if (initial && !root.state.value.get()) root.api.setValue(initial)
                        }
                        Input.Field(root, field)
                    },
                )
            }
        },
    )
}
