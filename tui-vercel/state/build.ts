import { resolve } from 'node:path'
import { check } from '../../lib/args.js'
import { createBuildWorkflow } from '../../tui/build.js'
import { droppedPath } from '../../tui/paths.js'
import { canPickFile, pickFile } from '../../tui/picker.js'
import { walk, optionsOf, resolveValue } from '../../tui/questions.js'
import { question } from '../components/Dialog.ts'
import type { Frame } from 'tui'
import type { Navigation, Platform } from './navigation.ts'
import type { Project } from './project.ts'

type Prompt = Parameters<typeof question>[1]
type Workflow = ReturnType<typeof createBuildWorkflow>
type Answer = { name: string; value: string; badge: string; shown: string }
type Notice =
    | string
    | { parts: (string | { link: string; to: { platform: Platform; section: string } })[] }

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Resolve the same conditional questions and implicit defaults as Ink. Only keep
// answers to visible questions, so Esc also undoes any defaults they implied.
export function createBuildDialog(project: Project, nav: Navigation, started: () => void) {
    let workflow: Workflow | undefined
    let dialog: AbortController | undefined
    let task: AbortController | undefined
    let prompt: Prompt | undefined
    let checkedApple = false
    const answers: Answer[] = []

    function close() {
        task?.abort()
        dialog?.abort()
        task = dialog = undefined
        workflow = prompt = undefined
        checkedApple = false
        answers.length = 0
    }

    function back() {
        if (!answers.length) return close()
        task?.abort()
        if (answers.pop()?.name === 'platform') checkedApple = false
        advance()
    }

    function notice(step: Prompt, value?: Notice) {
        if (!value) return
        if (typeof value === 'string') {
            step.warning = value
            return
        }
        const link = value.parts.find((part) => typeof part !== 'string')
        if (!link) return
        step.warning = value.parts.slice(0, value.parts.indexOf(link)).join('').trim()
        step.link = {
            label: link.link,
            press() {
                close()
                nav.openAccount(link.to.platform, link.to.section)
            },
        }
    }

    function advance() {
        if (!workflow) return
        const controller = new AbortController()
        task = controller
        const { signal } = controller
        const step: Prompt = {
            id: 'build-dialog',
            title: 'Build',
            note: 'uno build',
            gutter: 11,
            badge: 'Build',
            description: '',
            cancel: back,
            onAnswer() {},
            answers: answers.map((answer) => [answer.badge, answer.shown]),
        }
        prompt = step
        try {
            const values = Object.fromEntries(answers.map((answer) => [answer.name, answer.value]))
            const { all, next } = walk(workflow.args, values)
            if (!next) {
                const builder = project.builder!
                const target = workflow.buildTarget(all)
                close()
                if (!builder.active.length) {
                    builder.start(target)
                    started()
                }
                return
            }
            const arg = workflow.args[next]
            step.id += '-' + next
            step.badge = arg.badge[0].toUpperCase() + arg.badge.slice(1)
            step.description = resolveValue(arg.description, all)
            if (next === 'signing' && values.platform === 'ios' && !checkedApple) {
                const prepare = workflow.prepare.signing
                step.busy = prepare.text + '…'
                void prepare.run({ platform: values.platform }).then(() => {
                    if (signal.aborted) return
                    checkedApple = true
                    advance()
                    project.redraw()
                })
                return
            }
            const danger = resolveValue(arg.danger, all)
            step.danger = Boolean(danger)
            notice(step, danger ?? resolveValue(arg.warning, all))
            step.initial = resolveValue(arg.default, all)
            step.placeholder = resolveValue(arg.placeholder, all)
            step.secret = arg.secret
            if (arg.options) step.items = optionsOf(arg, all)
            step.onEdit = (value) => {
                step.draft = value
                step.error = undefined
            }
            if (arg.path && canPickFile()) {
                step.browse = async () => {
                    if (step.busy || signal.aborted) return
                    step.busy = 'Choosing file…'
                    try {
                        const path = await pickFile({
                            prompt: step.description,
                            folder: project.dir,
                            signal,
                        })
                        if (signal.aborted) return
                        step.busy = undefined
                        if (path) {
                            step.onEdit?.(String(path))
                            step.onAnswer(String(path))
                        }
                    } catch (error) {
                        step.error = message(error)
                    } finally {
                        if (!signal.aborted) {
                            step.busy = undefined
                            project.redraw()
                        }
                    }
                }
            }
            step.onAnswer = async (raw) => {
                if (step.busy || signal.aborted) return
                try {
                    const value = arg.path && raw ? resolve(project.dir!, droppedPath(raw)) : raw
                    const valid = check(next, arg, value, all)
                    if (valid !== true) {
                        step.error = String(valid)
                        return
                    }
                    if (arg.confirm) {
                        step.draft = raw
                        step.error = undefined
                        step.busy = arg.confirm.text + '…'
                        await arg.confirm.run(value, all)
                        if (signal.aborted) return
                    }
                    const item = step.items?.find((item) => item.value === value)
                    const shown = arg.secret
                        ? '••••••••'
                        : item
                          ? [item.label, item.hint].filter(Boolean).join(' ')
                          : raw
                    if (next === 'platform' && value === 'ios') workflow!.askApple()
                    answers.push({ name: next, value, shown, badge: step.badge })
                    advance()
                } catch (error) {
                    step.error = message(error)
                } finally {
                    if (step.busy && !signal.aborted) {
                        step.busy = undefined
                        project.redraw()
                    }
                }
            }
        } catch (error) {
            step.failure = message(error)
        }
    }

    function open() {
        const { builder, dir, execute } = project
        if (!builder || !dir || !execute || builder.active.length || prompt) return
        const controller = new AbortController()
        dialog = controller
        workflow = createBuildWorkflow(dir, async (args: string[]) => {
            const signal = args[0] === 'app-id' ? task!.signal : controller.signal
            return { data: await execute(args, signal) }
        })
        advance()
    }

    return {
        open,
        close,
        get active() {
            return Boolean(prompt)
        },
        draw(frame: Frame) {
            if (prompt) question(frame, prompt)
        },
    }
}
