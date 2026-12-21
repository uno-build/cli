import { inset, widthOf, type Frame, type Rect } from 'tui'
import { theme } from '../../tui/theme.js'
import { button } from '../components/Button.ts'
import { dialog, question } from '../components/Dialog.ts'
import { centered, label, panes, row } from '../components/Layout.ts'
import { createLog } from '../components/LogView.ts'
import { createList } from '../components/ScrollView.ts'
import { spinner } from '../components/Session.ts'
import type { Project, Target } from '../state/project.ts'

const platforms = [
    { value: 'web', label: 'Web' },
    { value: 'ios', label: 'iOS' },
    { value: 'android', label: 'Android' },
]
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

export function createRun(project: Project, log: ReturnType<typeof createLog>) {
    const list = createList()
    const demo = !project.dir
    let selected = project.targets[0].key
    let platform: string | undefined
    let draft: string | undefined
    let confirm: Target | undefined
    let choosing = false
    const visible = () => project.targets.filter((t) => demo || t.status !== 'idle')
    const current = (items = visible()) => items.find((t) => t.key === selected) ?? items.at(-1)

    function cancel() {
        choosing = false
        platform = undefined
        draft = undefined
        confirm = undefined
    }
    function start(target: Target) {
        cancel()
        selected = target.key
        if (target.status !== 'running') project.toggle(target)
    }
    function action(target = current()) {
        if (!target) {
            choosing = true
            return
        }
        if (target.status === 'running') project.toggle(target)
        else if (target.status === 'idle') confirm = target
        else if (target.status !== 'stopping') start(target)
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
                    hint: 'Enter run · Esc close',
                    cancel,
                },
                (area) => {
                    label(
                        frame,
                        row(area),
                        (demo ? 'Simulate output for ' : 'Run on ') + target.label + '?',
                        theme.text.primary,
                        theme.bg.raised,
                        true,
                    )
                    button(frame, row(area, 2), 'confirm-run', 'Run', () => start(target))
                    button(frame, row(area, 2, 9), 'cancel', 'Cancel', cancel, 'secondary')
                },
            )
            return
        }
        if (!choosing) return
        const base = {
            id: 'run-dialog',
            title: 'Run',
            note: 'uno run',
            gutter: 8,
            draft,
            onEdit(value: string) {
                draft = value
            },
        }
        if (!platform) {
            question(frame, {
                ...base,
                badge: 'Platform',
                description: 'Which platform should we run?',
                items: platforms,
                cancel,
                onAnswer(value) {
                    if (value === 'web') start(project.targets[0])
                    else {
                        platform = value
                        draft = undefined
                        project.scan?.()
                    }
                },
            })
            return
        }
        const targets = project.targets.filter((t) => t.platform === platform)
        const back = () => {
            draft = platform
            platform = undefined
        }
        if (project.scanning || !targets.length) {
            dialog(frame, { ...base, height: 2, hint: 'Esc back', cancel: back }, (area) => {
                label(
                    frame,
                    area,
                    project.scanning
                        ? 'Looking for devices…'
                        : 'No matching devices. ' + project.notice,
                    theme.text.secondary,
                    theme.bg.raised,
                )
            })
            return
        }
        question(frame, {
            ...base,
            badge: 'Device',
            description: 'Where should it run?',
            answers: [['Platform', title(targets[0])]],
            items: targets.map((t) => ({ value: t.key, label: subtitle(t), hint: version(t) })),
            cancel: back,
            onAnswer(value) {
                start(targets.find((t) => t.key === value)!)
            },
        })
    }

    function draw(frame: Frame, area: Rect) {
        const body = inset(area, [1, 2])
        const [left, right] = panes(frame, body, Math.min(34, body.columns - 30))
        const targets = visible()
        const target = current(targets)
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
                choose(i) {
                    selected = targets[i].key
                },
                draw(rect, i, bg) {
                    const item = targets[i]
                    const running = item.status === 'running'
                    const dot = running
                        ? theme.highlight
                        : item.status === 'failed'
                          ? theme.status.danger
                          : theme.text.disabled
                    label(frame, row(rect, 0, 0, 1), running ? spinner(frame.time) : '•', dot, bg)
                    const name = title(item)
                    label(frame, row(rect, 0, 2), name, theme.text.primary, bg, item === target)
                    label(
                        frame,
                        row(rect, 0, 2 + widthOf(name)),
                        version(item),
                        theme.text.tertiary,
                        bg,
                    )
                    label(frame, row(rect, 1, 2), subtitle(item), theme.text.tertiary, bg)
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
        const add = () => {
            choosing = true
        }
        button(frame, row(left, rows), 'run', '+ Run', add, 'tinted', { autoFocus: !demo })
        if (project.scan && project.notice && project.notice !== initialNotice)
            label(frame, row(left, rows + 2), project.notice, theme.text.tertiary)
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
    const initialNotice = project.notice
    return {
        draw,
        choose,
        action,
        get modal() {
            return choosing || Boolean(confirm)
        },
    }
}
