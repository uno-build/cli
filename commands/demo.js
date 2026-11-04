// Shows every output primitive of the CLI, to see them together and iterate on the look:
// questions (text, select, validation, a conditional one), the command line, spinners and
// the success and error lines. "uno demo --help" shows the help, "uno demo --auto" skips the
// questions.
import { defineArgs, parseFlags, resolveQuestions, run } from '../lib/args.js'
import { spinner } from '../lib/spinner.js'
import { command, error, indented, section, success } from '../lib/style.js'

const ARGS = defineArgs({
    name: {
        badge: 'mytext',
        description: 'A text with a default',
        default: 'My Game',
        required: true,
    },
    version: {
        badge: 'check',
        description: 'A text that is validated (try "1.0")',
        default: '1.0.0',
        validate: /^\d+\.\d+\.\d+$/,
    },
    engine: {
        badge: 'pick',
        description: 'A select: a label and hint, a label, and plain values',
        options: [
            { value: 'three', label: 'Three.js', hint: '(recommended)' },
            { value: 'pixi', label: 'PixiJS' },
            'babylon',
            'none',
        ],
        default: 'three',
    },
    extra: {
        badge: 'when',
        description: 'Asked only when the select is not "none"',
        options: ['yes', 'no'],
        default: 'yes',
        when: (args) => args.engine !== 'none',
    },
})

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
    const flags = parseFlags(ARGS, {
        description: 'Shows every output primitive of the CLI.',
    })
    console.log(section("    Let's create a game!   ", { background: 'lilac' }))
    console.log('')
    const args = await resolveQuestions(ARGS, flags)

    console.log(section('Spinners'))
    console.log('')
    await spinner('A step that works', () => wait(1500))
    await spinner('A step that fails', () =>
        wait(1000).then(() => Promise.reject(new Error('boom'))),
    ).catch(() => {})

    console.log(section('Lines'))
    console.log('')

    console.log(success('Something finished'))
    console.log(error('Something failed'))
    console.log(command(`uno create --title '${args.name}'`))

    console.log(section('Result'))
    console.log('')
    console.log(
        `${success(`${args.name} created successfully`)}\n\n${indented('cd my-game\nuno dev')}\n`,
    )
}

run(main)
