import {
    Button,
    Dialog,
    Listbox,
    center,
    inset,
    matchesShortcut,
    paint,
    split,
    text,
    truncate,
    widthOf,
    type AppOptions,
    type Frame,
    type Rect,
} from 'tui'
import { theme } from '../tui/theme.js'
import { colors, style } from './styles.ts'
import { createLog } from './log.ts'
import type { Project, Target } from './project.ts'

function button(
    frame: Frame,
    rect: Rect,
    id: string,
    label: string,
    press: () => void,
    disabled = false,
) {
    Button.Root(
        frame,
        {
            id,
            label,
            disabled,
            onPress() {
                press()
                frame.redraw()
            },
        },
        (root) => Button.Content(root, rect),
    )
}

function statusColor(status: string) {
    if (status === 'running') return theme.status.success
    if (status === 'stopping') return theme.highlight
    if (status === 'failed') return theme.status.danger
    return theme.text.secondary
}

export function createView(project: Project, quit: () => void, copy: (text: string) => void) {
    const log = createLog()
    let key = project.targets[0].key
    let pending: Target | undefined
    let copied = false
    let frameTooSmall = false

    function current() {
        return project.targets.find((t) => t.key === key) ?? project.targets[0]
    }

    function action() {
        const target = current()
        if (target.status === 'running') project.toggle(target)
        else if (target.status !== 'stopping') pending = target
    }

    function run() {
        if (pending) project.toggle(pending)
        pending = undefined
    }

    const options: AppOptions = {
        theme: colors,
        mouse: true,
        keys(input) {
            if (input.name === 'mouse') return false
            copied = false
            if (matchesShortcut(input, 'q')) quit()
            else if (frameTooSmall) return false
            else if (matchesShortcut(input, 'r')) action()
            else if (matchesShortcut(input, 'd') && project.scan) project.scan()
            else if (matchesShortcut(input, 'escape')) log.clear()
            else if (matchesShortcut(input, 'c') && log.selecting) {
                const value = log.selected(current().lines)
                if (value) {
                    copy(value)
                    copied = true
                }
                log.clear()
            } else return false
            return true
        },
        view(frame) {
            paint(frame, frame.rect, style(theme.text.primary))
            frameTooSmall = frame.rect.columns < 60 || frame.rect.rows < 13
            if (frameTooSmall) {
                text(frame, 0, 0, 'Resize to 60 × 13 or larger · q quit', colors.muted)
                return
            }
            const target = current()
            key = target.key
            const page = inset(frame.rect, [1, 2])
            const [header, , body, , footer] = split(page, 'rows', [1, 1, -1, 1, 2])
            const running = project.targets.filter((t) => t.status === 'running').length
            const summary = running + ' running'
            const x = text(frame, header.x, header.y, ' uno ', colors.highlight)
            text(
                frame,
                x + 2,
                header.y,
                truncate(project.name, header.columns - 22),
                style(theme.text.primary, theme.bg.page, true),
            )
            text(
                frame,
                header.x + header.columns - widthOf(summary),
                header.y,
                summary,
                style(running ? theme.status.success : theme.text.tertiary),
            )

            const sidebar = Math.min(34, Math.floor(body.columns * 0.35))
            const [left, right] = split(body, 'columns', [sidebar, -1], 2)
            const [heading, leftRule, list, , actions] = split(left, 'rows', [1, 1, -1, 1, 1])
            text(
                frame,
                heading.x,
                heading.y,
                'Targets',
                style(theme.text.primary, theme.bg.page, true),
            )
            Listbox.Root(
                frame,
                {
                    id: 'targets',
                    label: 'Targets',
                    typeahead: false,
                    value: target.key,
                    highlighted: target.key,
                    items: project.targets.map((t) => ({
                        value: t.key,
                        label:
                            (t.status === 'running' ? '● ' : t.status === 'failed' ? '× ' : '  ') +
                            t.label,
                    })),
                    onHighlight(next) {
                        key = next
                        copied = false
                    },
                },
                (root) => Listbox.Content(root, list),
            )

            const [title, detail, logRule, output] = split(right, 'rows', [1, 1, 1, -1])
            const state = target.status
            const label = truncate(target.label, title.columns - widthOf(state) - 3)
            text(frame, title.x, title.y, label, style(theme.text.primary, theme.bg.page, true))
            text(frame, title.x + widthOf(label) + 2, title.y, state, style(statusColor(state)))
            text(frame, detail.x, detail.y, truncate(target.detail, detail.columns), colors.muted)
            for (const [area, focused] of [
                [leftRule, frame.focused === 'targets/content'],
                [logRule, frame.focused === 'log-' + target.key + '/viewport'],
            ] as const) {
                text(
                    frame,
                    area.x,
                    area.y,
                    '─'.repeat(area.columns),
                    style(focused ? theme.brand.ring : theme.border.strong),
                )
            }
            log.draw(frame, output, target)

            const [toggle, scan] = split(actions, 'columns', [8, -1], 1)
            button(
                frame,
                toggle,
                'toggle',
                state === 'running' ? 'Stop' : 'Run',
                action,
                state === 'stopping',
            )
            if (project.scan) button(frame, scan, 'scan', 'Scan', project.scan, project.scanning)

            const [notice, keys] = split(footer, 'rows', [1, 1])
            const count =
                target.lines.length +
                (target.lines.length === 1 ? ' line' : ' lines') +
                (log.following ? '' : ' · paused')
            const message = log.selecting
                ? 'C copy selection · Esc clear'
                : copied
                  ? 'Copied'
                  : !log.following
                    ? 'Focus log and press End to follow'
                    : project.notice
            text(
                frame,
                notice.x,
                notice.y,
                truncate(message, notice.columns - widthOf(count) - 2),
                style(log.selecting || copied ? theme.brand.text : theme.text.secondary),
            )
            text(frame, notice.x + notice.columns - widthOf(count), notice.y, count, colors.muted)
            text(
                frame,
                keys.x,
                keys.y,
                truncate(
                    '↑↓ move   Tab focus   R run/stop   ' +
                        (project.scan ? 'D scan   ' : '') +
                        'Q quit',
                    keys.columns,
                ),
                colors.muted,
            )

            Dialog.Root(
                frame,
                {
                    id: 'confirm',
                    open: Boolean(pending),
                    title: 'Run application',
                    style: style(theme.text.secondary, theme.bg.overlay),
                    onOpenChange(open) {
                        if (!open) pending = undefined
                    },
                },
                (root) =>
                    Dialog.Content(
                        root,
                        center(frame.rect, Math.min(64, page.columns), 8),
                        (part) => {
                            if (!pending) return
                            const content = inset(part.rect, [1, 2])
                            const [question, command, , buttons] = split(
                                content,
                                'rows',
                                [1, 1, -1, 1],
                            )
                            const label =
                                (project.scan ? 'Run on ' : 'Simulate output for ') +
                                pending.label +
                                '?'
                            text(
                                frame,
                                question.x,
                                question.y,
                                truncate(label, question.columns),
                                colors.heading,
                            )
                            const subtitle = project.scan
                                ? 'uno ' + pending.args.join(' ')
                                : 'No processes will be started.'
                            text(
                                frame,
                                command.x,
                                command.y,
                                truncate(subtitle, command.columns),
                                style(theme.text.secondary, theme.bg.overlay),
                            )
                            const [yes, no] = split(buttons, 'columns', [9, 10], 2)
                            button(frame, yes, 'confirm-run', 'Run', run)
                            button(frame, no, 'cancel', 'Cancel', () => {
                                pending = undefined
                            })
                        },
                    ),
            )
        },
    }
    return { options, invalidate: log.invalidate }
}
