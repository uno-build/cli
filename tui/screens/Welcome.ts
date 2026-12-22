import { symbols } from '../lib/symbols.js'
import { existsSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { inset, widthOf, type Frame, type Rect } from 'tui'
import { recentProjects, projectName, forgetRecent } from '../../lib/projects.js'
import { check } from '../../lib/args.js'
import { ARGS } from '../../commands/create/args.mjs'
import { ago } from '../lib/recent.js'
import { theme } from '../lib/theme.js'
import { button } from '../components/Button.ts'
import { question, type Choice } from '../components/Dialog.ts'
import { label, pathLabel, row, rule } from '../components/Layout.ts'
import { createList } from '../components/ScrollView.ts'
import type { createLog } from '../components/LogView.ts'
import type { Selection } from '../components/Selectable.ts'
import type { Project } from '../state/project.ts'

function recent(list = recentProjects()) {
    return list.map(({ path, opened }) => ({
        path,
        opened,
        name: projectName(path) ?? basename(path),
        found: existsSync(join(path, 'uno.config.json')),
    }))
}

export function createWelcome(
    project: Project,
    log: ReturnType<typeof createLog>,
    selection: Selection,
    open: (path: string) => void,
    projects = recent(),
) {
    const list = createList()
    let selected = 0
    let creating = false
    let answers: string[] | undefined
    let draft: string | undefined
    let error: string | undefined
    const names = ['title', 'dir', 'engine', 'ui']
    const badge = (name: string) => (name === 'ui' ? 'UI' : name[0].toUpperCase() + name.slice(1))
    function create(frame: Frame) {
        if (!answers) return
        const step = answers.length
        const name = names[step]
        const arg = ARGS[name]
        const all = Object.fromEntries(names.map((n, i) => [n, answers![i]]))
        const initial = typeof arg.default === 'function' ? arg.default(all) : arg.default
        question(frame, {
            id: 'create-dialog',
            title: 'Create',
            note: 'uno create',
            gutter: 6,
            badge: badge(name),
            description: arg.description,
            initial,
            draft,
            onEdit(value) {
                draft = value
            },
            items: arg.options,
            error,
            answers: answers.map((value, i) => [
                badge(names[i]),
                ARGS[names[i]].options?.find((item: Choice) => item.value === value)?.label ??
                    value,
            ]),
            cancel() {
                error = undefined
                draft = undefined
                if (answers!.length) answers!.pop()
                else answers = undefined
            },
            onAnswer(value) {
                const checked = name === 'dir' ? resolve(project.dir!, value) : value
                const result = check(name, arg, checked, all)
                if (result !== true) {
                    error = String(result).replace(checked, () => value)
                    return
                }
                error = undefined
                draft = undefined
                answers!.push(value)
                if (answers!.length === names.length) {
                    const args = names.flatMap((n, i) => ['--' + n, answers![i]])
                    const title = answers![0]
                    answers = undefined
                    creating = true
                    project.create!(['create', ...args], title)
                }
            },
        })
    }
    function draw(frame: Frame, area: Rect) {
        const task = project.creation
        if (creating && task) {
            const rect = inset(area, [1, 2])
            const done = task.status !== 'running' && task.status !== 'stopping'
            log.draw(frame, { ...rect, rows: rect.rows - (done ? 2 : 0) }, task, {
                header: (r) =>
                    label(frame, r, task.label + ' · ' + task.detail, theme.text.primary),
            })
            if (done)
                button(
                    frame,
                    row(rect, rect.rows - 1),
                    'back',
                    '‹ Back',
                    () => {
                        creating = false
                    },
                    'link',
                )
            return
        }
        const count = Math.min(projects.length, Math.max(1, Math.floor((area.rows - 5) / 3)))
        const height = count ? count * 3 + 3 : 1
        const width = count ? Math.min(64, area.columns - 4) : 22
        const box = {
            x: area.x + Math.floor((area.columns - width) / 2),
            y: area.y + Math.floor((area.rows - height) / 2),
            columns: width,
            rows: height,
        }
        selected = Math.min(selected, Math.max(0, projects.length - 1))
        function remove(i: number) {
            selection.clear()
            projects = recent(recentProjects(forgetRecent(projects[i].path)))
        }
        function activate(i: number) {
            const item = projects[i]
            if (item.found && existsSync(join(item.path, 'uno.config.json'))) open(item.path)
        }
        if (count) {
            label(frame, row(box), 'Recent projects', theme.text.tertiary, theme.bg.page, true)
            list(
                frame,
                { ...box, y: box.y + 2, rows: count * 3 - 1 },
                {
                    id: 'recent',
                    autoFocus: true,
                    count: projects.length,
                    height: 2,
                    index: selected,
                    onScroll: selection.clear,
                    choose(i) {
                        selected = i
                        selection.clear()
                    },
                    activate,
                    keys(key) {
                        if (key.name !== 'backspace' && key.name !== 'delete') return false
                        remove(selected)
                        return true
                    },
                    draw(rect, i, bg, focused) {
                        if (rect.y > box.y + 2) rule(frame, { ...rect, y: rect.y - 1, rows: 1 })
                        const item = projects[i]
                        if (focused) label(frame, row(rect), '›', theme.brand.text, bg)
                        const opened = item.found
                            ? 'Opened ' + ago(item.opened)
                            : 'Not found: its folder is gone, or has no uno.config.json.'
                        const x = Math.max(6, width - widthOf(opened) - 3)
                        selection.cell(
                            frame,
                            row(rect, 0, 2, x - 4),
                            item.name,
                            item.found ? theme.highlight : theme.text.disabled,
                            bg,
                            true,
                            item.name,
                            () => activate(i),
                        )
                        label(
                            frame,
                            row(rect, 0, x, width - x - 3),
                            opened,
                            item.found ? theme.text.tertiary : theme.status.warning,
                            bg,
                        )
                        selection.cell(
                            frame,
                            row(rect, 1, 2),
                            item.path,
                            item.found ? theme.text.primary : theme.text.disabled,
                            bg,
                            false,
                            pathLabel(item.path, width - 3),
                            () => activate(i),
                        )
                        button(
                            frame,
                            row(rect, 0, width - 2, 1),
                            'remove-' + i,
                            symbols.close,
                            () => remove(i),
                            'link',
                            { focusable: false },
                        )
                    },
                },
            )
        }
        button(
            frame,
            row(box, height - 1, count ? 1 : 0),
            'create',
            '+ Create new project',
            () => {
                answers = []
            },
            'tinted',
            { autoFocus: !count },
        )
    }
    return {
        draw,
        create,
        get modal() {
            return Boolean(answers)
        },
    }
}
