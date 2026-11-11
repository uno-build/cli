// Shared argument handling for commands, in two steps: parseFlags reads the command line, and
// resolveQuestions completes the arguments the flags left out, asking for them.
//
//   const ARGS = defineArgs({
//       title: { description: 'The title', default: 'My Game', required: true },
//       engine: { description: 'Engine', options: ['three', 'pixi'], default: 'three' },
//       components: { description: 'Components', options: [...], when: (args) => args.ui === 'yes' },
//   })
//   run(async () => {
//       const flags = parseFlags(ARGS, { description: 'Creates a new project.' })
//       if (!flags.auto) console.log(section('Welcome'))
//       const args = await resolveQuestions(ARGS, flags)
//       ...
//   })
//
// Every key is a --flag with the same name ('app-id' → --app-id). Arguments given on the command line are not asked;
// the rest are asked with lib/prompt.js, in ARGS order. --auto asks nothing: missing arguments take
// their defaults. -h/--help prints the usage generated from ARGS and the description.
// After asking, the equivalent command line is printed in grey so it can be reused. Without a
// terminal, missing arguments are an error unless --auto is given.
//
// Argument properties:
//   description  Question text.
//   badge        Short text in the badge of the question, e.g. 'tmpl'. Default none.
//   default      Initial value, or a function of the arguments above it.
//   placeholder  Example shown in the question when there is no default; value or function.
//   options      List of allowed values; asked as a select. Each one is a value, or
//                { value, label, hint, aliases, when } to show label instead and hint next to it
//                when selected; aliases are other values a flag may give for it, e.g. an id, and
//                when a function of the arguments above it that leaves the option out when it
//                returns false, e.g. one that has nothing to act on. --help lists them all.
//                Or a function that returns the list, called only when it is needed, for
//                options found at run time (e.g. what is installed); --help does not list them.
//   required     The value cannot be empty.
//   validate     RegExp the value must match, or a function of the value that returns true or an
//                error message.
//   when         Function of the arguments above it; when it returns false the argument is skipped.
//   ask          false to never ask it: when its flag is not given it takes its default, which
//                must pass validate, or the command fails. Or a function of the arguments above
//                it, e.g. to ask only what is not saved yet, which may be async, e.g. to ask
//                only what a check finds wrong. Default true.
import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import {
    colorize,
    colors,
    command as commandStyle,
    error as errorLine,
    fitGutter,
} from './style.js'
import { Cancelled, select, text, toOptions } from './prompt.js'

const AUTO_HELP = 'Ask nothing: missing options take their defaults'

// Declares a command's arguments and returns them. It also widens the gutter to fit their
// badges, so everything the command prints lines up with its questions, including what it
// prints before asking. Call it where the command is loaded, before it prints anything.
export function defineArgs(ARGS) {
    fitGutter(Object.values(ARGS).map((arg) => arg.badge ?? ''))
    return ARGS
}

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
        else console.error(errorLine(error.message))
        process.exit(error.code)
    }
}

// Properties can be a value or a function of the answers so far.
function resolveValue(value, answers) {
    return typeof value === 'function' ? value(answers) : value
}

// Whether an argument is asked when its flag is not given; see the ask property.
// It may be async, e.g. to ask only what a check finds wrong.
async function asks(arg, answers = {}) {
    return (await resolveValue(arg.ask, answers)) !== false
}

// The names resolveQuestions asked for each result it returned, for wasAsked.
const ASKED = new WeakMap()

// Whether resolveQuestions asked something to get these arguments, and so printed questions.
export function wasAsked(args) {
    return (ASKED.get(args)?.size ?? 0) > 0
}

// The options of an argument, resolved when they are a function.
function optionList(arg, answers = {}) {
    return toOptions(resolveValue(arg.options, answers)).filter(
        (option) => !option.when || option.when(answers),
    )
}

// The values of an argument's options; flags and answers are these.
function optionValues(arg, answers) {
    return optionList(arg, answers).map((option) => option.value)
}

// Returns true, or an error message. Exported for the dialogs of the TUI, which ask the same.
export function check(name, arg, value, answers) {
    const text = String(value).trim()
    if (arg.required && !text) return `${name} is required`
    const aliases =
        arg.options && optionList(arg, answers).flatMap((option) => option.aliases ?? [])
    if (arg.options && !optionValues(arg, answers).includes(text) && !aliases.includes(text))
        return `Invalid ${name}: ${text} (options: ${optionValues(arg, answers).join(', ')})`
    if (arg.validate instanceof RegExp && !arg.validate.test(text))
        return `Invalid ${name}: ${text}`
    if (typeof arg.validate === 'function') return arg.validate(text)
    return true
}

// The command name comes from its script: commands/run-ios.js → "run ios".
function scriptCommand() {
    return basename(process.argv[1], '.js').replace('-', ' ')
}

function helpText(ARGS, description, command) {
    const rows = Object.entries(ARGS).map(([name, arg]) => {
        const notes = []
        // Defaults computed from other arguments depend on the answers, so only fixed ones are
        // shown, and not an empty one, which means none.
        if (arg.default !== undefined && arg.default !== '' && typeof arg.default !== 'function')
            notes.push(`default: ${arg.default}`)
        if (arg.required) notes.push('required')
        return {
            flag: `--${name}`,
            value: ' <value>',
            text: arg.description,
            notes,
            // Options found at run time are not looked up for the help.
            options:
                Array.isArray(arg.options) && toOptions(arg.options).map((option) => option.value),
        }
    })
    rows.push({ flag: '--auto', value: '', text: AUTO_HELP, notes: [] })
    rows.push({ flag: '-h, --help', value: '', text: 'Show this help', notes: [] })

    // Padding is measured on the plain text; colors are added after.
    const width = Math.max(...rows.map((row) => row.flag.length + row.value.length)) + 2
    const indent = ' '.repeat(2 + width)
    const lines = [
        `${colorize('Usage:', colors.bold)} uno ${command} ${colorize('[options]', colors.dim)}`,
        '',
    ]
    if (description) lines.push(description, '')
    lines.push(colorize('Options:', colors.bold))
    for (const { flag, value, text, notes, options } of rows) {
        const padding = ' '.repeat(width - flag.length - value.length)
        const suffix = notes.length > 0 ? ` ${colorize(`(${notes.join(', ')})`, colors.dim)}` : ''
        lines.push(
            `  ${colorize(flag, colors.cyan)}${colorize(value, colors.dim)}${padding}${text}${suffix}`,
        )
        if (options) lines.push(`${indent}${colorize(options.join(', '), colors.dim)}`)
    }
    return lines.join('\n')
}

// A first argument that is not a flag, as the flag given: "uno build ios" reaches build.js as
// "build.js ios", which firstAsFlag(argv, 'platform') reads as "--platform ios".
export function firstAsFlag(argv, name) {
    const [first, ...rest] = argv
    return first !== undefined && !first.startsWith('-') ? [`--${name}`, first, ...rest] : argv
}

// Reads the command line: the flags given for ARGS, checked, and --auto. Returns
// { given: { name: value }, auto, command }, for resolveQuestions. -h/--help stops with the help text
// and an invalid flag with an error (CommandError). description is shown in --help; command
// defaults to the name of the running script.
export function parseFlags(
    ARGS,
    { description, command = scriptCommand(), argv = process.argv.slice(2) } = {},
) {
    const options = Object.fromEntries(Object.keys(ARGS).map((name) => [name, { type: 'string' }]))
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
        const value = parsed.values[name]
        if (value !== undefined) given[name] = value
    }

    for (const [name, value] of Object.entries(given)) {
        const result = check(name, ARGS[name], value)
        if (result !== true) fail(result)
    }
    return { given, auto: parsed.values.auto, command }
}

// The given value of an argument, or else its default, checked: an invalid or missing one fails.
function givenOrDefault(name, arg, given, answers) {
    const value = given[name] ?? resolveValue(arg.default, answers)
    if (value === undefined) fail(`--${name} is required`)
    const result = check(name, arg, value, answers)
    if (result !== true) fail(result)
    return value
}

// Non-interactive: each argument takes its given value or its default, in ARGS order.
function resolveDefaults(ARGS, given) {
    const answers = {}
    for (const [name, arg] of Object.entries(ARGS)) {
        if (arg.when && !arg.when(answers)) continue
        answers[name] = givenOrDefault(name, arg, given, answers)
    }
    return answers
}

// The flags still missing from here on: the arguments not given whose "when" holds, counting
// unanswered ones with their defaults.
async function missingFlags(ARGS, given, answers) {
    const values = {}
    const flags = []
    for (const [name, arg] of Object.entries(ARGS)) {
        if (arg.when && !arg.when(values)) continue
        values[name] =
            name in answers
                ? answers[name]
                : name in given
                  ? given[name]
                  : resolveValue(arg.default, values)
        if (!(name in given) && !(name in answers) && (await asks(arg, values)))
            flags.push(`--${name}`)
    }
    return flags
}

// Asks the arguments not given, in ARGS order, so defaults, placeholders and "when" see the
// answers above them.
// Returns { answers, asked }, asked being the names of the ones asked.
async function ask(ARGS, given, { stdin, stdout }) {
    const answers = {}
    const asked = new Set()
    for (const [name, arg] of Object.entries(ARGS)) {
        if (arg.when && !arg.when(answers)) continue
        if (name in given) {
            answers[name] = given[name]
            continue
        }
        if (!(await asks(arg, answers))) {
            answers[name] = givenOrDefault(name, arg, given, answers)
            continue
        }
        // Without a terminal (CI, scripts, another program) nobody can answer, so stop instead of
        // guessing; --auto makes taking the defaults explicit.
        if (!stdin.isTTY || !stdout.isTTY) {
            const flags = await missingFlags(ARGS, given, answers)
            fail(
                `There is no terminal to ask ${flags.join(', ')}. Pass them as flags, or --auto to use their defaults.`,
            )
        }
        // The placeholder is a hint for when there is no default to fill in.
        const placeholder = resolveValue(arg.placeholder, answers)
        const initial = resolveValue(arg.default, answers)
        const message =
            placeholder && initial === undefined
                ? `${arg.description} (e.g. ${placeholder})`
                : arg.description
        const question = { message, badge: arg.badge, input: stdin, output: stdout }
        try {
            const options = arg.options && optionList(arg, answers)
            const values = options && options.map((option) => option.value)
            answers[name] = options
                ? await select({
                      ...question,
                      options,
                      initial: values.includes(initial) ? initial : values[0],
                  })
                : (
                      await text({
                          ...question,
                          initial: initial ?? '',
                          validate: (value) => check(name, arg, value, answers),
                      })
                  ).trim()
        } catch (error) {
            if (error instanceof Cancelled) fail('Cancelled')
            throw error
        }
        asked.add(name)
    }
    return { answers, asked }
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
        .map((name) => `--${name} ${shellQuote(args[name])}`)
    return ['uno', command, ...flags].join(' ')
}

// Completes the arguments from the flags of parseFlags: the ones not given are asked, or take
// their defaults with --auto. Returns { name: value }, or throws a CommandError when an answer
// or a combination is invalid. stdin and stdout are where questions are read and drawn, and the
// command line printed (tests). printCommand: false leaves that command line out.
export async function resolveQuestions(
    ARGS,
    { given, auto, command },
    { stdin = process.stdin, stdout = process.stdout, printCommand = true } = {},
) {
    const { answers: args, asked } = auto
        ? { answers: resolveDefaults(ARGS, given), asked: new Set() }
        : await ask(ARGS, given, { stdin, stdout })
    ASKED.set(args, asked)

    // A given argument missing from the answers was skipped by its "when", e.g. --components with --ui no.
    for (const name of Object.keys(given)) {
        if (!(name in args)) fail(`--${name} does not apply with these options`)
    }
    // When everything came from flags, the user already typed this command. The ones neither
    // given nor asked are left out of it, as they were not chosen.
    const chosen = Object.fromEntries(
        Object.entries(args).filter(([name]) => name in given || asked.has(name)),
    )
    if (printCommand && asked.size > 0)
        stdout.write(`${commandStyle(commandLine(ARGS, chosen, command))}\n`)
    return args
}
