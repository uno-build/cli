// Shared argument handling for commands, in two steps: parseFlags reads the command line, and
// resolveArgs completes the arguments the flags left out with their defaults. Nothing is ever
// asked: the TUI asks with the same ARGS (see tui/components/QuestionsDialog.jsx) and passes
// every answer as a flag, and an agent passes the flags it needs.
//
//   const ARGS = defineArgs({
//       title: { description: 'The title', default: 'My Game', required: true },
//       engine: { description: 'Engine', options: ['three', 'pixi'], default: 'three' },
//       components: { description: 'Components', options: [...], when: (args) => args.ui === 'yes' },
//   })
//   run(async () => {
//       const args = resolveArgs(ARGS, parseFlags(ARGS, { description: 'Creates a new project.' }))
//       ...
//   })
//
// Every key is a --flag with the same name ('app-id' → --app-id). A missing argument takes its
// default, and one without a default is an error event that lists its options, so whoever runs
// the command can pass it next time. -h/--help is a result event with the usage, generated from
// ARGS and the description (see usage).
//
// Argument properties:
//   description  What the argument is; the question of the TUI.
//   default      Value when the flag is not given, or a function of the arguments above it and
//                of the flags given, e.g. to follow from flags below it.
//   options      List of allowed values. Each one is a value, or { value, label, hint, aliases,
//                when }: label is shown instead of the value and hint next to it, aliases are
//                other values a flag may give for it, e.g. a name for an id, and when a function
//                of the arguments above it that leaves the option out when it returns false.
//                Or a function of the arguments above it that returns the list, for options found
//                at run time (e.g. what is installed); --help does not list them.
//   required     The value cannot be empty.
//   validate     RegExp the value must match, or a function of the value and of the arguments
//                above it that returns true or an error message.
//   when         Function of the arguments above it; when it returns false the argument is skipped.
//   type         'boolean' for a flag without value, like --exit-on-error: true when given, and false
//                when not. The rest are strings. A boolean one with options, of the values true and
//                false, is asked as a select with them.
// Only for the questions of the TUI:
//   badge        Short text in the badge of the question, e.g. 'tmpl'.
//   placeholder  Example shown when there is no default; value or function.
//   secret       true for a password: the TUI hides it as it is typed and once answered.
//   danger       Text in red under the question, for what answering it may lose, or why it would not
//                work; or a function of the arguments above it that gives one, or nothing.
//   warning      Text in yellow under the question, for what to mind in answering it, like a secret
//                that it writes out; or a function of the arguments above it that gives one, or nothing.
//   path         true for a file: the TUI takes one dropped onto the terminal, quoted or escaped as
//                the terminal pastes it.
//   ask          false to never ask it, or a function of the arguments above it, which may be
//                async, e.g. to ask only what is not saved yet. Default true.
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { CommandError, Done, fail, run } from './output.js'

export { CommandError, fail, run }

// Declares a command's arguments and returns them. A value given bare goes to the argument whose
// options have it (see positionalArg), so two arguments cannot have the same one: that throws.
export function defineArgs(ARGS) {
    const owners = new Map()
    for (const [name, arg] of Object.entries(ARGS)) {
        for (const value of positionalValues(arg)) {
            if (owners.has(value))
                throw new Error(`${value} is an option of --${owners.get(value)} and --${name}`)
            owners.set(value, name)
        }
    }
    return ARGS
}

// Options are values or { value, label, hint, ... }; this gives them all as objects.
export function toOptions(options) {
    return options.map((option) => (typeof option === 'string' ? { value: option } : option))
}

// The values an argument takes bare, without its flag: those of its options and their aliases, when
// they are a list, not a function, and it is not a boolean.
function positionalValues(arg) {
    if (arg.type === 'boolean' || !Array.isArray(arg.options)) return []
    return toOptions(arg.options).flatMap((option) => [
        String(option.value),
        ...(option.aliases ?? []),
    ])
}

// Properties can be a value or a function of the answers so far.
function resolveValue(value, answers, given) {
    return typeof value === 'function' ? value(answers, given) : value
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

// The options of an argument as they go in an event: { value, label?, hint? }.
function optionsOf(arg, answers) {
    if (!arg.options) return undefined
    return optionList(arg, answers).map(({ value, label, hint }) => ({ value, label, hint }))
}

// Returns true, or an error message. Exported for the dialogs of the TUI, which ask the same.
export function check(name, arg, value, answers) {
    const text = arg.secret ? String(value) : String(value).trim()
    if (arg.required && !text) return `${name} is required`
    const aliases =
        arg.options && optionList(arg, answers).flatMap((option) => option.aliases ?? [])
    if (
        arg.options &&
        !optionValues(arg, answers).map(String).includes(text) &&
        !aliases.includes(text)
    )
        return `Invalid ${name}: ${text} (options: ${optionValues(arg, answers).join(', ')})`
    if (arg.validate instanceof RegExp && !arg.validate.test(text))
        return `Invalid ${name}: ${text}`
    if (typeof arg.validate === 'function') return arg.validate(text, answers ?? {})
    return true
}

// Fails with an invalid_arg error when the value does not pass check.
function checkOrFail(name, arg, value, answers) {
    const result = check(name, arg, value, answers)
    if (result !== true) {
        fail(result, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: name,
            value,
            options: optionsOf(arg, answers),
        })
    }
}

// The command name comes from its script: commands/run-ios.js → "run ios", when run.js is a command
// too, and commands/app-id.js → "app-id" (see bin/uno.js).
function scriptCommand() {
    const name = basename(process.argv[1], '.js')
    const [parent] = name.split('-')
    return name.includes('-') && existsSync(join(dirname(process.argv[1]), `${parent}.js`))
        ? name.replace('-', ' ')
        : name
}

// The usage of a command, which --help gives as its result: every flag with its description, and
// its fixed default and options; positional when an option may be given without its flag. Defaults and options computed from other arguments depend on
// them, so they are left out.
export function usage(ARGS, description, command) {
    const args = Object.entries(ARGS).map(([name, arg]) => ({
        name,
        flag: `--${name}`,
        description: arg.description,
        required: Boolean(arg.required),
        ...(arg.type === 'boolean' ? { type: 'boolean' } : {}),
        ...(arg.default !== undefined && typeof arg.default !== 'function'
            ? { default: arg.default }
            : {}),
        ...(Array.isArray(arg.options)
            ? {
                  options: toOptions(arg.options).map(({ value, label, hint }) => ({
                      value,
                      label,
                      hint,
                  })),
              }
            : {}),
        ...(positionalValues(arg).length ? { positional: true } : {}),
        ...(arg.when ? { conditional: true } : {}),
    }))
    return { command: `uno ${command}`, description: description ?? null, args }
}

// The argument whose options take a bare value, so "uno run web" is "uno run --platform web" (see
// positionalValues). defineArgs makes sure that there is one at most; with none, a usage error.
function positionalArg(ARGS, value, command) {
    const name = Object.keys(ARGS).find((name) => positionalValues(ARGS[name]).includes(value))
    if (name) return name
    fail(`Unexpected argument: ${value}`, {
        code: 'usage',
        exitCode: 2,
        value,
        hint: `Run "uno ${command} --help" to see the options.`,
    })
}

// Reads the command line: the flags given for ARGS, checked. Returns { given: { name: value },
// command }, for resolveArgs. -h/--help finishes with the usage as the result (Done), and a flag
// that does not exist or an invalid one is a usage error (CommandError). description goes in the
// usage; command defaults to the name of the running script.
export function parseFlags(
    ARGS,
    { description, command = scriptCommand(), argv = process.argv.slice(2) } = {},
) {
    const options = Object.fromEntries(
        Object.entries(ARGS).map(([name, arg]) => [
            name,
            { type: arg.type === 'boolean' ? 'boolean' : 'string' },
        ]),
    )
    options.help = { type: 'boolean', short: 'h', default: false }
    let parsed
    try {
        parsed = parseArgs({ args: argv, options, allowPositionals: true })
    } catch (error) {
        fail(error.message, {
            code: 'usage',
            exitCode: 2,
            hint: `Run "uno ${command} --help" to see the options.`,
        })
    }
    if (parsed.values.help) throw new Done(usage(ARGS, description, command))

    const given = {}
    for (const name of Object.keys(ARGS)) {
        const value = parsed.values[name]
        if (value !== undefined) given[name] = value
    }
    for (const value of parsed.positionals) {
        const name = positionalArg(ARGS, value, command)
        if (given[name] !== undefined)
            fail(`${value} is for --${name}, which is given already`, {
                code: 'usage',
                exitCode: 2,
                arg: name,
                value,
                hint: `Run "uno ${command} --help" to see the options.`,
            })
        given[name] = value
    }

    // Options that are a function depend on the arguments above, which resolveArgs has: those are
    // checked there.
    for (const [name, value] of Object.entries(given)) {
        const arg = ARGS[name]
        if (arg.type !== 'boolean' && typeof arg.options !== 'function')
            checkOrFail(name, arg, value)
    }
    return { given, command }
}

// Completes the arguments from the flags of parseFlags, in ARGS order, so defaults and "when"
// see the arguments above them: each one takes its given value or else its default. Returns
// { name: value }, or throws a CommandError: missing_arg for an argument without value nor
// default, with its options, invalid_arg for a default that does not pass, and
// arg_not_applicable for a flag that its "when" skips, e.g. --components with --ui no.
export function resolveArgs(ARGS, { given }) {
    const args = {}
    for (const [name, arg] of Object.entries(ARGS)) {
        if (arg.when && !arg.when(args)) continue
        if (arg.type === 'boolean') {
            args[name] = given[name] ?? resolveValue(arg.default, args, given) ?? false
            continue
        }
        const value = given[name] ?? resolveValue(arg.default, args, given)
        if (value === undefined) {
            fail(`--${name} is required`, {
                code: 'missing_arg',
                exitCode: 2,
                arg: name,
                description: arg.description,
                options: optionsOf(arg, args),
            })
        }
        checkOrFail(name, arg, value, args)
        args[name] = value
    }
    for (const name of Object.keys(given)) {
        if (!(name in args)) {
            fail(`--${name} does not apply with these options`, {
                code: 'arg_not_applicable',
                exitCode: 2,
                arg: name,
            })
        }
    }
    return args
}
