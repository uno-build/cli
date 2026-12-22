import { symbols } from '../lib/symbols.js'
import {
    Dialog,
    Input,
    Listbox,
    center,
    clusterAt,
    clusterEnd,
    definePrimitive,
    inset,
    split,
    text,
    widthOf,
    wrap,
    type Color,
    type Frame,
    type Key,
    type PrimitiveContext,
    type Rect,
    type RootProps,
} from 'tui'
import { palette, theme } from '../lib/theme.js'
import { style } from '../theme.ts'
import { button } from './Button.ts'
import { label, row } from './Layout.ts'

type Hint = [key: string, action: string]

// Only pointer movement changes the highlight. A stationary mouse must not
// override subsequent arrow keys or wheel navigation.
interface HoverProps extends RootProps {
    highlight: (row: number) => void
}
const OptionHover = definePrimitive({
    name: 'option-hover',
    state: (_: PrimitiveContext<HoverProps>) => ({}),
    api: () => ({}),
    slots: (slot, Root) => ({
        Root,
        Body: slot('body', {
            mouse({ mouse }, { props, rect }) {
                if (mouse?.action !== 'move') return false
                props.highlight(mouse.y - rect.y)
                return true
            },
        }),
    }),
})

export function dialog(
    frame: Frame,
    opts: {
        id: string
        title: string
        note: string
        hints: Hint[]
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
    const border = style(theme.border.strong, bg)
    Dialog.Root(
        frame,
        {
            id: opts.id,
            open: true,
            label: opts.title,
            glyphs: { border: 'single' },
            style: border,
            theme: { border },
            onOpenChange(open) {
                if (!open) opts.cancel()
            },
            keys: opts.keys,
        },
        (root) =>
            Dialog.Content(root, rect, (part) => {
                const padding = opts.height + 8 <= rect.rows ? 1 : 0
                const gap = opts.height + 6 <= rect.rows ? 1 : 0
                const area = inset(part.rect, [padding, 2])
                const [header, , content, , footer] = split(area, 'rows', [1, gap, -1, gap, 1])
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
                const muted = style(theme.text.tertiary, bg)
                const shortcut = style(theme.text.secondary, bg)
                let x = footer.x
                for (const [key, action] of opts.hints) {
                    if (x > footer.x) x = text(frame, x, footer.y, ' · ', muted, footer)
                    x = text(frame, x, footer.y, key, shortcut, footer)
                    x = text(frame, x, footer.y, ' ' + action, muted, footer)
                }
            }),
    )
}

function drawPlaceholder(frame: Frame, field: Rect, value: string, focused: boolean) {
    const bg = theme.bg.raised
    // Ink uses the first character as a block cursor until the user starts editing.
    const end = focused ? clusterEnd(clusterAt(value, 0)) : 0
    const cursor = { inverse: true, bg: bg as Color }
    const x = text(frame, field.x, field.y, value.slice(0, end), cursor, field)
    text(frame, x, field.y, value.slice(end), style(theme.text.tertiary, bg), field)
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
        placeholder?: string
        draft?: string
        onEdit?: (value: string) => void
        items?: Choice[]
        warning?: string
        danger?: boolean
        link?: { label: string; press: () => void }
        secret?: boolean
        browse?: () => void
        busy?: string
        failure?: string
        error?: string
        onAnswer: (value: string) => void
        cancel: () => void
    },
) {
    const { items, initial, answers = [] } = opts
    const status = opts.busy ?? opts.failure
    const hints: Hint[] = []
    if (!status) {
        hints.push(['Enter', items ? 'choose' : 'accept'])
        if (!items && initial) hints.push(['Tab', 'edit the default'])
        if (opts.browse) hints.push(['Ctrl+O', 'browse'])
    }
    hints.push(['Esc', answers.length ? 'back' : 'close'])
    const offset = opts.gutter + 4
    const width = Math.min(76, frame.rect.columns - 6) - 6 - offset
    const description = wrap(opts.description, width)
    const warning = opts.warning && !status ? wrap(opts.warning, width) : []
    const link = status ? undefined : opts.link
    const links = link ? 1 : 0
    const errors = opts.error ? wrap(opts.error, width) : []
    const info = status ? wrap(status, width) : []
    const fieldRows = status ? info.length : items ? Math.min(items.length, 8) : 1
    let editDefault: (() => void) | undefined
    dialog(
        frame,
        {
            ...opts,
            hints,
            height:
                answers.length * 2 +
                description.length +
                warning.length +
                links +
                fieldRows +
                errors.length,
            keys(key) {
                if (!status && key.ctrl && key.base === 'o' && opts.browse) {
                    opts.browse()
                    return true
                }
                if (key.name !== 'tab' || !editDefault) return false
                editDefault()
                return true
            },
        },
        (area) => {
            const bg = theme.bg.raised
            // In a short terminal, give the prompt and the editable field
            // priority over the trail of previously answered questions.
            const needed =
                description.length +
                warning.length +
                links +
                (status ? info.length : 1) +
                errors.length
            const visible = Math.min(
                answers.length,
                Math.max(0, Math.floor((area.rows - needed) / 2)),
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
            let y = visible * 2
            label(
                frame,
                row(area, y, 1),
                opts.badge.padStart(opts.gutter),
                theme.brand.text,
                bg,
                true,
            )
            for (const line of description)
                label(frame, row(area, y++, offset), line, theme.text.primary, bg, true)
            if (status) {
                for (const line of info)
                    label(
                        frame,
                        row(area, y++, offset),
                        line,
                        opts.failure ? theme.status.danger : theme.text.secondary,
                        bg,
                    )
                return
            }
            for (const line of warning.slice(
                0,
                Math.max(0, area.rows - y - 1 - errors.length - links),
            ))
                label(
                    frame,
                    row(area, y++, offset),
                    line,
                    opts.danger ? theme.status.danger : theme.status.warning,
                    bg,
                )
            if (link)
                button(
                    frame,
                    row(area, y++, offset),
                    opts.id + '-link',
                    link.label,
                    link.press,
                    'link',
                )
            const errorRows = Math.min(errors.length, area.rows - y - 1)
            const field = {
                ...row(area, y, offset),
                rows: area.rows - y - errorRows,
            }
            for (let i = 0; i < errorRows; i++)
                label(
                    frame,
                    row(area, area.rows - errorRows + i, offset),
                    errors[i],
                    theme.status.danger,
                    bg,
                )
            const id = opts.id + '-' + opts.badge
            if (items) {
                const padding = 2
                const activeBg = palette.brand[950]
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
                        spacing: { padding },
                        wheelAsArrows: true,
                        defaultHighlighted: opts.draft ?? initial,
                        onHighlight: opts.onEdit,
                        onValueChange: opts.onAnswer,
                        style: style(theme.text.secondary, bg),
                        theme: { highlight: style(theme.text.primary, activeBg, true) },
                        glyphs: { check: '' },
                    },
                    (root) => {
                        OptionHover.Root(
                            frame,
                            {
                                id: id + '-hover',
                                highlight(row) {
                                    const item = items[root.state.offset + row]
                                    if (item) root.api.highlight(item.value)
                                },
                            },
                            (hover) => OptionHover.Body(hover, field),
                        )
                        Listbox.Content(root, field)
                        const index = items.findIndex((item) => item.value === root.api.current())
                        const y = index - root.state.offset
                        if (y < 0 || y >= field.rows) return
                        // Listbox's root style overrides the highlight's foreground and weight.
                        label(frame, row(field, y, 0, 1), '›', theme.brand.text, activeBg)
                        label(
                            frame,
                            row(field, y, padding, field.columns - 2 * padding),
                            items[index].label,
                            theme.text.primary,
                            activeBg,
                            true,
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
                        placeholder: initial || opts.placeholder,
                        agent: opts.secret ? 'secret' : undefined,
                        defaultValue: opts.draft,
                        onValueChange: opts.onEdit,
                        onSubmit(value) {
                            opts.onAnswer(opts.secret ? value : value.trim() || initial || '')
                            frame.redraw()
                        },
                        style: style(theme.text.primary, bg),
                    },
                    (root) => {
                        editDefault = () => {
                            if (initial && !root.state.value.get()) root.api.setValue(initial)
                        }
                        if (opts.browse) {
                            button(
                                frame,
                                row(field, 0, field.columns - 11),
                                id + '-browse',
                                `Browse${symbols.pending}`,
                                opts.browse,
                                'secondary',
                            )
                            field.columns -= 12
                        }
                        const placeholder = root.props.placeholder
                        if (!opts.secret && placeholder && !root.state.value.get()) {
                            Input.Field(root, field, (part) => {
                                part.state.offset = 0
                                drawPlaceholder(frame, field, placeholder, part.focused)
                            })
                        } else if (!opts.secret) Input.Field(root, field)
                        else
                            Input.Field(root, field, (part) => {
                                // Never draw the original text, including on paste and while editing.
                                const value = root.state.value.get()
                                const cursor = Array.from(value.slice(0, root.state.cursor)).length
                                const start = Math.max(0, cursor - field.columns + 1)
                                part.state.offset = start
                                const count = Math.min(
                                    field.columns,
                                    Array.from(value).length - start,
                                )
                                label(frame, field, symbols.dot.repeat(count), theme.text.primary, bg)
                                if (part.focused)
                                    frame.cursor = { x: field.x + cursor - start, y: field.y }
                            })
                    },
                )
            }
        },
    )
}
