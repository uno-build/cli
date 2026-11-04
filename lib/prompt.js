// Interactive questions on the terminal, built on @clack/core (keys, cursor and redrawing) with
// our own look:
//
//    name   The title of the project     badge grey while asking, green once answered
//           My Game                       the value, in grey once answered
//
//   const title = await text({ message: 'Title', initial: 'My Game', badge: 'name' })
//   const engine = await select({ message: 'Engine', options: [{ value: 'three', label: 'Three.js' }, 'pixi'], badge: 'eng' })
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

// Free text. Enter on an empty input takes initial, shown in grey until something is typed, and
// Tab writes it into the input to edit it. validate(value) returns true or an error message.
export function text({
    message,
    badge: label,
    initial = '',
    validate = () => true,
    input,
    output,
}) {
    const indent = badgeIndent(label)
    const prompt = new TextPrompt({
        input,
        output,
        defaultValue: initial,
        // Clack validates what was typed; an empty input stands for initial.
        validate: (value) => {
            const result = validate(value || initial)
            return result === true ? undefined : result
        },
        render() {
            if (this.state === 'submit' || this.state === 'cancel')
                return answered(this.state, label, message, this.value)
            const shown = this.userInput
                ? this.userInputWithCursor
                : colorize(initial[0] ?? ' ', colors.inverse) +
                  colorize(initial.slice(1), colors.dim)
            // The error line is always there, empty without an error, so the frame keeps its height:
            // Clack redraws only the lines that change, and gets a line that appears or disappears
            // wrong (it overwrites the input at the bottom of the terminal, and crashes on a key
            // that changes nothing else, like Tab).
            const error =
                this.state === 'error' ? `${indent}${colorize(this.error, colors.red)}` : ''
            return `${badgeRow(label, 'asking', message)}\n${indent}${shown}\n${error}`
        },
    })
    // Clack has already dropped the Tab from the input when this runs, and redraws after it.
    prompt.on('key', (_char, key) => {
        if (key?.name === 'tab' && !prompt.userInput && initial) prompt._setUserInput(initial, true)
    })
    return ask(prompt)
}

// Options are values or { value, label, hint }; this gives them all as objects. label is what is
// shown, the value by default, and hint is shown in grey next to the option under the cursor.
export function toOptions(options) {
    return options.map((option) => (typeof option === 'string' ? { value: option } : option))
}

// One of options, moved with the arrows (or j/k) and chosen with Enter; returns its value. The
// option under the cursor has a green ● and its hint, and the rest a grey ○, in grey too.
export function select({ message, badge: label, options, initial, input, output }) {
    const indent = badgeIndent(label)
    const shown = (option) => option.label ?? option.value
    return ask(
        new SelectPrompt({
            input,
            output,
            options: toOptions(options),
            initialValue: initial,
            render() {
                if (this.state === 'submit' || this.state === 'cancel')
                    return answered(this.state, label, message, shown(this.options[this.cursor]))
                const lines = this.options.map((option, i) =>
                    i === this.cursor
                        ? `${indent}${colorize(symbols.selected, colors.green)} ${shown(option)}${option.hint ? ` ${colorize(option.hint, colors.dim)}` : ''}`
                        : `${indent}${colorize(`${symbols.unselected} ${shown(option)}`, colors.dim)}`,
                )
                return [
                    badgeRow(
                        label,
                        'asking',
                        `${message} ${colorize(symbols.selectHint, colors.dim)}`,
                    ),
                    ...lines,
                ].join('\n')
            },
        }),
    )
}
