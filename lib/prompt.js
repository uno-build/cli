// Interactive questions on the terminal, built on @clack/core (keys, cursor and redrawing) with
// our own look:
//
//    name   The title of the project     badge grey while asking, green once answered
//           My Game                       the value, in grey once answered
//
//   const title = await text({ message: 'Title', initial: 'My Game', badge: 'name' })
//   const engine = await select({ message: 'Engine', options: ['three', 'pixi'], badge: 'eng' })
//
// Ctrl+C or Esc reject the question with Cancelled.
import { SelectPrompt, TextPrompt, isCancel } from '@clack/core'
import { badge as badgeRow, badgeIndent, colorize, colors, symbols } from './style.js'

export class Cancelled extends Error {
    constructor() {
        super('Cancelled')
    }
}

// What stays on screen once a question is answered or cancelled. Clack adds a newline after
// it, which leaves a blank line before the next question.
function answered(state, label, message, value) {
    return `${badgeRow(label, state === 'submit' ? 'done' : 'cancelled', message)}\n${badgeIndent(label)}${colorize(String(value ?? ''), colors.dim)}\n`
}

async function ask(prompt) {
    const value = await prompt.prompt()
    if (isCancel(value)) throw new Cancelled()
    return value
}

// Free text. Enter on an empty input takes initial, shown in grey until something is typed.
// validate(value) returns true or an error message.
export function text({ message, badge: label, initial = '', validate = () => true, input, output }) {
    const indent = badgeIndent(label)
    return ask(
        new TextPrompt({
            input,
            output,
            defaultValue: initial,
            // Clack validates what was typed; an empty input stands for initial.
            validate: (value) => {
                const result = validate(value || initial)
                return result === true ? undefined : result
            },
            render() {
                if (this.state === 'submit' || this.state === 'cancel') return answered(this.state, label, message, this.value)
                const shown = this.userInput
                    ? this.userInputWithCursor
                    : colorize(initial[0] ?? ' ', colors.inverse) + colorize(initial.slice(1), colors.dim)
                const error = this.state === 'error' ? `\n${indent}${colorize(this.error, colors.red)}` : ''
                return `${badgeRow(label, 'asking', message)}\n${indent}${shown}${error}`
            },
        }),
    )
}

// One of options, moved with the arrows (or j/k) and chosen with Enter. The option under the
// cursor has a green ● and the rest a grey ○, in grey too.
export function select({ message, badge: label, options, initial, input, output }) {
    const indent = badgeIndent(label)
    return ask(
        new SelectPrompt({
            input,
            output,
            options: options.map((option) => ({ value: option })),
            initialValue: initial,
            render() {
                if (this.state === 'submit' || this.state === 'cancel') return answered(this.state, label, message, this.options[this.cursor].value)
                const lines = this.options.map(({ value }, i) =>
                    i === this.cursor
                        ? `${indent}${colorize(symbols.selected, colors.green)} ${value}`
                        : `${indent}${colorize(`${symbols.unselected} ${value}`, colors.dim)}`,
                )
                return [badgeRow(label, 'asking', `${message} ${colorize(symbols.selectHint, colors.dim)}`), ...lines].join('\n')
            },
        }),
    )
}
