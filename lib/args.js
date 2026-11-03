// Shared argument handling for commands. Each command declares its arguments as an ARGS object
// and calls resolveArgs(ARGS):
//
//   const ARGS = {
//       title: { description: 'The title', default: 'My Game', required: true },
//       engine: { description: 'Engine', options: ['three', 'pixi'], default: 'three' },
//       components: { description: 'Components', options: [...], when: (args) => args.ui === 'yes' },
//   }
//   run(async () => {
//       const { args, auto } = await resolveArgs(ARGS, { description: 'Creates a new project.' })
//       ...
//   })
//
// Every key is a --flag (appId → --app-id). Arguments given on the command line are not asked;
// the rest are asked with prompts, in ARGS order. --auto asks nothing: missing arguments take
// their defaults. -h/--help prints the usage generated from ARGS and the description.
// After asking, the equivalent command line is printed in grey so it can be reused.
//
// Argument properties:
//   description  Question text.
//   default      Initial value, or a function of the arguments above it.
//   placeholder  Example shown in the question when there is no default; value or function.
//   options      List of allowed values; asked as a select.
//   required     The value cannot be empty.
//   validate     RegExp the value must match.
//   when         Function of the arguments above it; when it returns false the argument is skipped.
import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import prompts from 'prompts'
import { ansi, colorize } from '../commands/bundle/shared.mjs'

const BOLD = '\u001b[1m'
const AUTO_HELP ='Ask nothing: missing options take their defaults'

// Thrown by fail() and --help, and turned into output and an exit code by run(), so commands
// stop the same way everywhere and tests can catch it instead of the process exiting.
export class CommandError extends Error {
    constructor(message, code = 1) {
        super(message)
        this.code = code
    }
}

export function fail(message) {
    throw new CommandError(message)
}

// Runs a command's main function: a CommandError with code 0 (--help) is printed to stdout,
// any other one as ✖ message to stderr, and the process exits with its code.
export async function run(main) {
    try {
        await main()
    } catch (error) {
        if (!(error instanceof CommandError)) throw error
        if (error.code === 0) console.log(error.message)
        else console.error(`${colorize('✖', ansi.red)} ${error.message}`)
        process.exit(error.code)
    }
}

// appId → app-id
function flagName(name) {
    return name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)
}

// Properties can be a value or a function of the answers so far.
function resolveValue(value, answers) {
    return typeof value === 'function' ? value(answers) : value
}

// Returns true, or an error message.
function check(name, arg, value) {
    const text = String(value).trim()
    if (arg.required && !text) return `${name} is required`
    if (arg.options && !arg.options.includes(text)) return `Invalid ${name}: ${text} (options: ${arg.options.join(', ')})`
    if (arg.validate && !arg.validate.test(text)) return `Invalid ${name}: ${text}`
    return true
}

// The command name comes from its script: commands/run-ios.js → "run ios".
function scriptCommand() {
    return basename(process.argv[1], '.js').replace('-', ' ')
}

function helpText(ARGS, description, command) {
    const rows = Object.entries(ARGS).map(([name, arg]) => {
        const notes = []
        // Defaults computed from other arguments depend on the answers, so only fixed ones are shown.
        if (arg.default !== undefined && typeof arg.default !== 'function') notes.push(`default: ${arg.default}`)
        if (arg.required) notes.push('required')
        return { flag: `--${flagName(name)}`, value: ' <value>', text: arg.description, notes, options: arg.options }
    })
    rows.push({ flag: '--auto', value: '', text: AUTO_HELP, notes: [] })
    rows.push({ flag: '-h, --help', value: '', text: 'Show this help', notes: [] })

    // Padding is measured on the plain text; colors are added after.
    const width = Math.max(...rows.map((row) => row.flag.length + row.value.length)) + 2
    const indent = ' '.repeat(2 + width)
    const lines = [`${colorize('Usage:', BOLD)} uno ${command} ${colorize('[options]', ansi.dim)}`, '']
    if (description) lines.push(description, '')
    lines.push(colorize('Options:', BOLD))
    for (const { flag, value, text, notes, options } of rows) {
        const padding = ' '.repeat(width - flag.length - value.length)
        const suffix = notes.length > 0 ? ` ${colorize(`(${notes.join(', ')})`, ansi.dim)}` : ''
        lines.push(`  ${colorize(flag, ansi.cyan)}${colorize(value, ansi.dim)}${padding}${text}${suffix}`)
        if (options) lines.push(`${indent}${colorize(options.join(', '), ansi.dim)}`)
    }
    return lines.join('\n')
}

// Reads --flags into { given: { name: value }, auto }. -h/--help stops with the help text.
function parseArgv(ARGS, argv, description, command) {
    const options = Object.fromEntries(Object.keys(ARGS).map((name) => [flagName(name), { type: 'string' }]))
    options.auto = { type: 'boolean', default: false }
    options.help = { type: 'boolean', short: 'h', default: false }
    let parsed
    try {
        parsed = parseArgs({ args: argv, options })
    } catch (error) {
        fail(`${error.message}\nRun "uno ${command} --help" to see the options.`)
    }
    if (parsed.values.help) throw new CommandError(helpText(ARGS, description, command), 0)

    const given = {}
    for (const name of Object.keys(ARGS)) {
        const value = parsed.values[flagName(name)]
        if (value !== undefined) given[name] = value
    }

    for (const [name, value] of Object.entries(given)) {
        const result = check(name, ARGS[name], value)
        if (result !== true) fail(result)
    }
    return { given, auto: parsed.values.auto }
}

// Translates an ARGS entry into a prompts question. ARGS order is the question order,
// so functions only see the answers to the arguments above them.
function toQuestion(name, arg) {
    return {
        name,
        type: (_, answers) => {
            if (arg.when && !arg.when(answers)) return null
            return arg.options ? 'select' : 'text'
        },
        message: (_, answers) => {
            // prompts has no placeholder; show it as a hint when there is no default to prefill.
            const placeholder = resolveValue(arg.placeholder, answers)
            return placeholder && arg.default === undefined ? `${arg.description} (e.g. ${placeholder})` : arg.description
        },
        choices: arg.options?.map((option) => ({ title: option, value: option })),
        initial: (_, answers) => {
            const value = resolveValue(arg.default, answers)
            return arg.options ? Math.max(0, arg.options.indexOf(value)) : value
        },
        format: (value) => (typeof value === 'string' ? value.trim() : value),
        validate: (value) => check(name, arg, value),
    }
}

// Non-interactive: each argument takes its given value or its default, in ARGS order.
function resolveDefaults(ARGS, given) {
    const answers = {}
    for (const [name, arg] of Object.entries(ARGS)) {
        if (arg.when && !arg.when(answers)) continue
        const value = given[name] ?? resolveValue(arg.default, answers)
        if (value === undefined) fail(`--${flagName(name)} is required`)
        const result = check(name, arg, value)
        if (result !== true) fail(result)
        answers[name] = value
    }
    return answers
}

async function ask(ARGS, given) {
    // Questions whose name is in the override are answered with that value instead of asked.
    prompts.override(given)
    const questions = Object.entries(ARGS).map(([name, arg]) => toQuestion(name, arg))
    return prompts(questions, { onCancel: () => fail('Cancelled') })
}

// Quotes a value for the shell only when it needs it: My Game → 'My Game'.
function shellQuote(value) {
    const text = String(value)
    return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`
}

// The command that resolves to these args without asking anything: every argument, in ARGS order.
export function commandLine(ARGS, args, command) {
    const flags = Object.keys(ARGS)
        .filter((name) => name in args)
        .map((name) => `--${flagName(name)} ${shellQuote(args[name])}`)
    return ['uno', command, ...flags].join(' ')
}

// Returns { args: { name: value }, auto }. Throws a CommandError on invalid arguments or --help.
// description is shown in --help; command defaults to the name of the running script.
// stdout receives the equivalent command line after asking (tests).
export async function resolveArgs(ARGS, { description, command = scriptCommand(), argv = process.argv.slice(2), stdout = process.stdout } = {}) {
    const { given, auto } = parseArgv(ARGS, argv, description, command)
    const args = auto ? resolveDefaults(ARGS, given) : await ask(ARGS, given)

    // A given argument missing from the answers was skipped by its "when", e.g. --components with --ui no.
    for (const name of Object.keys(given)) {
        if (!(name in args)) fail(`--${flagName(name)} does not apply with these options`)
    }
    // When everything came from flags, the user already typed this command.
    const asked = Object.keys(args).some((name) => !(name in given))
    if (!auto && asked) stdout.write(`${colorize(`$ ${commandLine(ARGS, args, command)}`, ansi.dim)}\n`)
    return { args, auto }
}
