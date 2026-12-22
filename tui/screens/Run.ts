import { symbols } from '../lib/symbols.js'
import { inset, widthOf, type Frame, type Rect } from 'tui'
import { theme } from '../lib/theme.js'
import { button } from '../components/Button.ts'
import { dialog, question } from '../components/Dialog.ts'
import { centered, label, panes, row } from '../components/Layout.ts'
import { createLog } from '../components/LogView.ts'
import { createList } from '../components/ScrollView.ts'
import { spinner } from '../components/Session.ts'
import { createRunDialog, platforms } from '../state/run.ts'
import type { Navigation } from '../state/navigation.ts'
import type { Selection } from '../components/Selectable.ts'
import type { Project, Target } from '../state/project.ts'

const title = (t: Target) => platforms.find((p) => p.value === t.platform)!.label
const subtitle = (t: Target) => (t.label === title(t) ? t.detail : t.label + ' (' + t.detail + ')')
const version = (t: Target) => (t.os ? ' ' + t.os.split('.').slice(0, 2).join('.') : '')
const actions: Record<string, string> = {
    running: 'Stop',
    failed: 'Retry',
    idle: 'Run',
    stopped: 'Start',
    exited: 'Start',
}

export function createRun(
    project: Project,
    log: ReturnType<typeof createLog>,
    nav: Navigation,
    selection: Selection,
) {
    const list = createList()
    const demo = !project.dir
    let selected = project.targets[0]?.key
    let confirm: Target | undefined
    const chooser = createRunDialog(project, (spec) => {
        selected = spec.key
        nav.tab = 'run'
        project.start(spec)
    })
    const current = () => project.targets.find((t) => t.key === selected) ?? project.targets.at(-1)

    function cancel() {
        confirm = undefined
        chooser.cancel()
    }
    function action(target = current()) {
        if (!target) return chooser.open()
        selected = target.key
        if (target.status === 'running') project.stop(target)
        else if (target.status === 'idle') confirm = target
        else if (target.status !== 'stopping') project.start(target)
    }
    function choose(frame: Frame) {
        if (confirm) {
            const target = confirm
            dialog(
                frame,
                {
                    id: 'confirm',
                    title: 'Run',
                    note: 'uno run',
                    height: 3,
                    hints: [
                        ['Enter', 'run'],
                        ['Esc', 'close'],
                    ],
                    cancel,
                },
                (area) => {
                    label(
                        frame,
                        row(area),
                        'Simulate output for ' + target.label + '?',
                        theme.text.primary,
                        theme.bg.raised,
                        true,
                    )
                    button(frame, row(area, 2), 'confirm-run', 'Run', () => {
                        cancel()
                        project.start(target)
                    })
                    button(frame, row(area, 2, 9), 'cancel', 'Cancel', cancel, 'secondary')
                },
            )
            return
        }
        const step = chooser.current
        if (!step) return
        question(frame, {
            ...step,
            id: 'run-dialog',
            title: 'Run',
            note: chooser.note,
            gutter: 8,
            answers: chooser.answers,
            cancel: chooser.back,
            onEdit(value) {
                step.draft = value
                step.error = undefined
            },
            onAnswer(value) {
                if (step.busy || step.failure) return
                step.draft = value
                step.accept?.(value)
            },
        })
    }

    function draw(frame: Frame, area: Rect) {
        const body = inset(area, [1, 2])
        const [left, right] = panes(frame, body, Math.min(34, body.columns - 30))
        const targets = project.targets
        const target = current()
        const amount = Math.max(1, Math.floor((left.rows - 1) / 3))
        const rows = Math.min(left.rows - 1, Math.min(amount, targets.length) * 3)
        list(
            frame,
            {
                ...left,
                rows: Math.min(rows, Math.max(0, Math.min(amount, targets.length) * 3 - 1)),
            },
            {
                id: 'targets',
                height: 2,
                count: targets.length,
                index: target ? targets.indexOf(target) : 0,
                autoFocus: demo,
                onScroll: selection.clear,
                choose(i) {
                    selection.clear()
                    selected = targets[i].key
                },
                draw(rect, i, bg) {
                    const item = targets[i]
                    const running = item.status === 'running'
                    const dot =
                        running || item.status === 'stopping'
                            ? theme.highlight
                            : item.status === 'failed'
                              ? theme.status.danger
                              : theme.text.disabled
                    label(frame, row(rect, 0, 0, 1), running ? spinner(frame.time) : symbols.dot, dot, bg)
                    const name = title(item)
                    label(frame, row(rect, 0, 2), name, theme.text.primary, bg, item === target)
                    label(
                        frame,
                        row(rect, 0, 2 + widthOf(name)),
                        version(item),
                        theme.text.tertiary,
                        bg,
                    )
                    const select = () => {
                        selected = item.key
                        frame.focus('targets')
                    }
                    selection.cell(
                        frame,
                        row(rect, 1, 2),
                        subtitle(item),
                        theme.text.tertiary,
                        bg,
                        false,
                        subtitle(item),
                        select,
                    )
                    const caption = actions[item.status]
                    if (caption)
                        button(
                            frame,
                            row(rect, 0, rect.columns - widthOf(caption) - 3),
                            'action-' + item.key,
                            caption,
                            () => action(item),
                            'tinted',
                            { focusable: item === target },
                        )
                },
            },
        )
        const add = () => chooser.open()
        button(frame, row(left, rows), 'run', '+ Run', add, 'tinted', { autoFocus: !demo })
        if (chooser.notice) label(frame, row(left, rows + 2), chooser.notice, theme.text.tertiary)
        log.draw(frame, right, target ?? { key: 'empty', lines: [] }, {
            header(rect) {
                const name = target ? title(target) : 'Logs'
                label(frame, rect, name, theme.text.primary, theme.bg.page, true)
                if (target)
                    label(
                        frame,
                        row(
                            rect,
                            0,
                            widthOf(name),
                            rect.columns - widthOf(name) - (log.following ? 0 : 7),
                        ),
                        version(target) + ' · ' + subtitle(target),
                        theme.text.tertiary,
                    )
                if (target && !log.following)
                    label(frame, row(rect, 0, rect.columns - 6), 'paused', theme.highlight)
            },
            empty(rect) {
                const y = Math.max(0, Math.round((rect.rows - 3) / 2))
                const prompt = 'Nothing is running'
                label(frame, centered(rect, y, prompt), prompt)
                const line = centered(rect, y + 2, '+ Run starts the app')
                button(frame, line, 'run-link', '+ Run', add, 'link')
                label(frame, row(line, 0, 5), ' starts the app', theme.text.tertiary)
            },
        })
    }
    return {
        draw,
        choose,
        action,
        scan: chooser.scan,
        install: chooser.open,
        cancel,
        get modal() {
            return Boolean(chooser.current || confirm)
        },
    }
}
