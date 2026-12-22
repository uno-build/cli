import { symbols } from '../lib/symbols.js'
import {
    definePrimitive,
    inset,
    paint,
    split,
    text,
    widthOf,
    type Frame,
    type Key,
    type Rect,
    type PrimitiveContext,
    type RootProps,
} from 'tui'
import { durationText, timeText } from '../lib/events.js'
import { summaryOf } from '../lib/session.js'
import { palette, theme } from '../lib/theme.js'
import type { SessionCommand } from '../state/project.ts'
import { style } from '../theme.ts'
import { button, control, keyboardFocus, inputMode } from './Button.ts'
import { centered, label, panes, row, rule } from './Layout.ts'
import { createLog } from './LogView.ts'
import { createList } from './ScrollView.ts'

const raised = theme.bg.raised
const clock = (time: number) => timeText(time).slice(0, 8)
export const spinner = (time: number) => symbols.frames[Math.floor(time / 80) % symbols.frames.length]

function mark(frame: Frame, rect: Rect, command: SessionCommand, bar = false, bg = raised) {
    if (command.running) label(frame, rect, bar ? spinner(frame.time) : symbols.dot, theme.highlight, bg)
    else if (command.status === 'exited')
        label(
            frame,
            rect,
            symbols.success,
            bar || Date.now() - command.ended! < 4000 ? theme.status.success : theme.text.tertiary,
            bg,
        )
    else if (command.status === 'failed') label(frame, rect, symbols.failure, theme.status.danger, bg)
    else label(frame, rect, symbols.dot, theme.text.disabled, bg)
}
function status(command: SessionCommand) {
    const took = command.ended == null ? '' : durationText(command.ended - command.started)
    switch (command.status) {
        case 'running':
            return 'Running'
        case 'stopping':
            return `Stopping${symbols.pending}`
        case 'exited':
            return 'Done in ' + took
        case 'failed':
            return 'Failed in ' + took
        default:
            return 'Stopped'
    }
}

interface PanelProps extends RootProps {
    close: () => void
    keys: (key: Key) => boolean
}
const Panel = definePrimitive({
    name: 'session-panel',
    state: (_: PrimitiveContext<PanelProps>) => ({}),
    api: () => ({}),
    slots: (slot, Root) => ({
        Root,
        Body: slot('body', {
            trap: {
                outsidePress(key, part) {
                    if (key.mouse?.button !== 'left') return false
                    part.props.close()
                    return true
                },
                escape(_, part) {
                    part.props.close()
                    return true
                },
            },
            keysFirst(_, part) {
                inputMode(part.frame, true)
                return false
            },
            keys(key, part) {
                return part.props.keys(key)
            },
            mouse: (key) => key.mouse?.action === 'move',
        }),
    }),
})

export function createSession(copy: (text: string) => void) {
    const list = createList()
    const log = createLog(copy)
    let open = false
    let selected: number | undefined
    const shown = (commands: SessionCommand[]) =>
        commands.findLast((c) => c.running && c.args[0] !== 'run') ?? commands.at(-1)
    function toggle(commands: SessionCommand[]) {
        open = !open
        selected = shown(commands)?.id
        log.clear()
    }
    function bar(frame: Frame, rect: Rect, commands: SessionCommand[]) {
        const command = shown(commands)
        paint(frame, rect, style(theme.text.tertiary, raised))
        rule(frame, inset(row(rect), [0, 1]), false, raised)
        rule(frame, inset(row(rect, 2), [0, 1]), false, raised)
        const caption = open ? '↓ Close' : '↑ Logs'
        control(
            frame,
            rect,
            { id: 'session-bar', label: caption, press: () => toggle(commands) },
            ({ hover, focused }) => {
                const x = rect.columns - widthOf(caption) - 2
                if (command) mark(frame, row(rect, 1, 2), command, true)
                const start = command ? 4 : 2
                label(
                    frame,
                    row(rect, 1, start, x - start - 2),
                    command?.text ?? 'No commands run yet',
                    theme.text.tertiary,
                    raised,
                )
                text(frame, rect.x + x, rect.y + 1, caption, {
                    ...style(hover ? palette.brand[200] : theme.brand.text, raised),
                    underline: focused,
                })
            },
        )
    }
    function draw(
        frame: Frame,
        page: Rect,
        screen: Rect,
        commands: SessionCommand[],
        keys: (key: Key) => boolean,
    ) {
        const footer = { ...page, y: page.y + page.rows - 3, rows: 3 }
        if (!open) {
            bar(frame, footer, commands)
            return footer.y
        }
        const height = Math.min(screen.rows, Math.max(12, Math.round((page.rows * 2) / 3)))
        const panel = { ...page, y: footer.y - height, rows: height }
        const props: PanelProps = { id: 'session', close: () => toggle(commands), keys }
        Panel.Root(frame, props, (root) =>
            Panel.Body(root, { ...panel, rows: height + 3 }, () => {
                paint(frame, panel, style(theme.text.primary, raised))
                rule(frame, inset(row(panel), [0, 1]), false, raised)
                const area = inset(panel, [1, 2])
                const [left, right] = panes(
                    frame,
                    area,
                    Math.min(64, Math.max(22, Math.floor(page.columns * 0.4))),
                    raised,
                )
                const [heading, line, body] = split(left, 'rows', [1, 1, -1])
                label(frame, heading, 'Commands', theme.text.primary, raised, true)
                rule(
                    frame,
                    line,
                    keyboardFocus(frame) && frame.focused === 'session-list/body',
                    raised,
                )
                const current = commands.find((c) => c.id === selected) ?? commands.at(-1)
                list(frame, body, {
                    id: 'session-list',
                    index: current ? commands.indexOf(current) : 0,
                    count: commands.length,
                    loop: false,
                    raised: true,
                    choose(i) {
                        selected = commands[i].id
                    },
                    draw(rect, i, bg) {
                        const command = commands[i]
                        mark(frame, row(rect, 0, 1), command, false, bg)
                        label(
                            frame,
                            row(rect, 0, 3),
                            clock(command.started),
                            theme.text.tertiary,
                            bg,
                        )
                        const name = command.args[0]
                        label(
                            frame,
                            row(rect, 0, 12),
                            name,
                            theme.text.primary,
                            bg,
                            command === current,
                        )
                        label(
                            frame,
                            row(rect, 0, 13 + widthOf(name)),
                            summaryOf(command.args),
                            theme.text.secondary,
                            bg,
                        )
                    },
                })
                log.draw(
                    frame,
                    right,
                    { key: String(current?.id), lines: current?.lines ?? [] },
                    {
                        raised: true,
                        header(rect) {
                            if (!current) return
                            const stop = current.status === 'running'
                            const value = status(current) + ' · ' + clock(current.started)
                            const remaining = rect.columns - (stop ? 8 : 0)
                            label(
                                frame,
                                row(rect, 0, Math.max(0, remaining - widthOf(value)), remaining),
                                value,
                                current.status === 'failed'
                                    ? theme.status.danger
                                    : theme.text.tertiary,
                                raised,
                            )
                            if (stop)
                                button(
                                    frame,
                                    row(rect, 0, rect.columns - 6),
                                    'session-stop',
                                    'Stop',
                                    () => current.stop(),
                                )
                        },
                        empty(rect) {
                            const y = Math.max(0, Math.round((rect.rows - 4) / 2))
                            for (const [index, value] of [
                                'Nothing has run yet',
                                '',
                                'Each command of uno the TUI runs',
                                'shows here, with its log',
                            ].entries()) {
                                label(
                                    frame,
                                    centered(rect, y + index, value),
                                    value,
                                    index ? theme.text.tertiary : theme.text.secondary,
                                    raised,
                                )
                            }
                        },
                    },
                )
                bar(frame, footer, commands)
            }),
        )
        return panel.y
    }
    return {
        get open() {
            return open
        },
        show(id: number) {
            open = true
            selected = id
            log.clear()
        },
        toggle,
        draw,
        log,
    }
}
