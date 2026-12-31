import { symbols } from '../lib/symbols.js'
import { resolve } from 'node:path'
import { check } from '../../lib/args.js'
import { droppedPath } from '../lib/paths.js'
import { canPickFile, pickFile } from '../lib/picker.js'
import { walk, optionsOf, resolveValue } from '../lib/questions.js'
import { question } from '../components/Dialog.ts'
import { developerIdWizard, type DeveloperIdWizard } from '../components/DeveloperIdWizard.ts'
import type { Frame } from 'tui'
import type { Navigation, Platform } from './navigation.ts'
import type { Project } from './project.ts'

type Prompt = Parameters<typeof question>[1] & { wizard?: DeveloperIdWizard }
export type Answers = Record<string, string>
export interface Form {
    id: string
    title: string
    note: string
    args: Record<
        string,
        {
            badge: string
            description: unknown
            options?: unknown
            danger?: unknown
            warning?: unknown
            wizard?: (
                back: () => void,
                close: () => void,
                answers: Answers,
                signal: AbortSignal,
            ) => DeveloperIdWizard
            pickFrom?: () => string
            default?: unknown
            placeholder?: unknown
            path?: boolean
            folder?: boolean
            secret?: boolean
            backTo?: string
            confirm?: { text: string; run: (value: string, all: Answers) => Promise<unknown> }
        }
    >
    submit: (answers: Answers) => void
    prepare?: (
        name: string,
        values: Answers,
    ) => { text: string; run: () => Promise<void> } | undefined
    answered?: (name: string, value: string) => void
    back?: (name: string) => void
}
type Answer = { name: string; value: string; badge: string; shown: string }
type Notice =
    | string
    | { parts: (string | { link: string; to: { platform: Platform; section: string } })[] }

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Resolve the same conditional questions and implicit defaults as Ink. Only keep
// answers to visible questions, so Esc also undoes any defaults they implied.
export function createQuestions(project: Project, nav: Navigation) {
    let form: Form | undefined
    let dialog: AbortController | undefined
    let task: AbortController | undefined
    let prompt: Prompt | undefined
    const answers: Answer[] = []

    function close() {
        task?.abort()
        dialog?.abort()
        task = dialog = undefined
        form = prompt = undefined
        answers.length = 0
    }

    function back() {
        if (!answers.length) return close()
        task?.abort()
        // After a credential was saved, go back to its source, never replay the import.
        let last = answers.pop()!
        const destination = form?.args[last.name].backTo
        if (destination) {
            while (answers.length && last.name !== destination) last = answers.pop()!
        }
        form?.back?.(last.name)
        advance(last)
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

    function advance(previous?: Answer) {
        if (!form) return
        const current = form
        const controller = new AbortController()
        task = controller
        const { signal } = controller
        const step: Prompt = {
            id: current.id,
            title: current.title,
            note: current.note,
            gutter: 12,
            badge: '',
            description: '',
            cancel: back,
            onAnswer() {},
            answers: answers.map((answer) => [answer.badge, answer.shown]),
        }
        prompt = step
        try {
            const values = Object.fromEntries(answers.map((answer) => [answer.name, answer.value]))
            const { all: resolved, next } = walk(current.args, values)
            const all = resolved as Answers
            if (!next) {
                close()
                current.submit(all)
                return
            }
            const arg = current.args[next]
            step.id += '-' + next
            step.badge = arg.badge[0].toUpperCase() + arg.badge.slice(1)
            step.description = resolveValue(arg.description, all)
            const prepare = current.prepare?.(next, values)
            if (prepare) {
                step.busy = prepare.text + symbols.pending
                void prepare
                    .run()
                    .then(() => {
                        if (signal.aborted) return
                        advance()
                        project.redraw()
                    })
                    .catch((error) => {
                        if (signal.aborted) return
                        step.busy = undefined
                        step.failure = message(error)
                        project.redraw()
                    })
                return
            }
            const danger = resolveValue(arg.danger, all)
            step.danger = Boolean(danger)
            step.wizard = arg.wizard?.(back, close, all, signal)
            if (step.wizard && previous?.name === next) step.draft = previous.value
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
                    step.busy = `Choosing file${symbols.pending}`
                    try {
                        const path = await pickFile({
                            prompt: step.description,
                            folder:
                                arg.folder && step.initial
                                    ? droppedPath(step.initial)
                                    : arg.pickFrom?.() ?? project.dir,
                            directory: arg.folder,
                            signal,
                        })
                        if (signal.aborted) return
                        step.busy = undefined
                        if (path) {
                            step.onEdit?.(String(path))
                            if (!step.wizard) step.onAnswer(String(path))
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
                    const confirm = step.wizard?.confirm ?? arg.confirm
                    if (confirm) {
                        step.draft = raw
                        step.error = undefined
                        step.busy = confirm.text + symbols.pending
                        await confirm.run(value, all)
                        if (signal.aborted) return
                    }
                    const item = step.items?.find((item) => item.value === value)
                    const shown = arg.secret
                        ? `${symbols.dot}${symbols.dot}${symbols.dot}${symbols.dot}${symbols.dot}${symbols.dot}${symbols.dot}${symbols.dot}`
                        : item
                          ? [item.label, item.hint].filter(Boolean).join(' ')
                          : raw
                    current.answered?.(next, value)
                    answers.push({
                        name: next,
                        value,
                        shown: step.wizard?.team ? 'Saved for team ' + step.wizard.team : shown,
                        badge: step.badge,
                    })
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

    return {
        open(next: Form) {
            close()
            dialog = new AbortController()
            form = next
            advance()
        },
        close,
        get signal() {
            return task!.signal
        },
        get lifetime() {
            return dialog!.signal
        },
        get active() {
            return Boolean(prompt)
        },
        draw(frame: Frame) {
            if (prompt?.wizard) developerIdWizard(frame, prompt.wizard, prompt)
            else if (prompt) question(frame, prompt)
        },
    }
}
