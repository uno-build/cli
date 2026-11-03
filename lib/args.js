// Shared argument handling for commands. Each command declares its arguments as an ARGS object
// and calls resolveArgs(ARGS):
//
//   const ARGS = {
//       title: { description: 'The title', default: 'My Game', required: true },
//       engine: { description: 'Engine', options: ['three', 'pixi'], default: 'three' },
//       components: { description: 'Components', options: [...], when: (args) => args.ui === 'yes' },
//   }
//   const { args, auto } = await resolveArgs(ARGS)
//
// Every key is a --flag (appId → --app-id). Arguments given on the command line are not asked;
// the rest are asked with prompts, in ARGS order. --auto asks nothing: missing arguments take
// their defaults.
//
// Argument properties:
//   description  Question text.
//   default      Initial value, or a function of the arguments above it.
//   placeholder  Example shown in the question when there is no default; value or function.
//   options      List of allowed values; asked as a select.
//   required     The value cannot be empty.
//   validate     RegExp the value must match.
//   when         Function of the arguments above it; when it returns false the argument is skipped.
import { parseArgs } from 'node:util'
import prompts from 'prompts'

export function fail(message) {
    console.error(`✖ ${message}`)
    process.exit(1)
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

// Reads --flags into { given: { name: value }, auto }.
function parseArgv(ARGS, argv) {
    const options = Object.fromEntries(Object.keys(ARGS).map((name) => [flagName(name), { type: 'string' }]))
    options.auto = { type: 'boolean', default: false }
    let parsed
    try {
        parsed = parseArgs({ args: argv, options })
    } catch (error) {
        fail(error.message)
    }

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

// Returns { args: { name: value }, auto }. Exits with an error on invalid arguments.
export async function resolveArgs(ARGS, argv = process.argv.slice(2)) {
    const { given, auto } = parseArgv(ARGS, argv)
    const args = auto ? resolveDefaults(ARGS, given) : await ask(ARGS, given)

    // A given argument missing from the answers was skipped by its "when", e.g. --components with --ui no.
    for (const name of Object.keys(given)) {
        if (!(name in args)) fail(`--${flagName(name)} does not apply with these options`)
    }
    return { args, auto }
}
