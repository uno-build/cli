import { toOptions } from '../../lib/args.js'

export const resolveValue = (value, answers) =>
    typeof value === 'function' ? value(answers) : value

// The answers given, with the defaults of the questions never asked above the next one, and the
// next question: the first argument, in ARGS order, that is not answered, whose `when` holds and
// that is asked (see the ask property in lib/args.js). A question never asked takes its default,
// as on the command line, so that the questions below it see it, and its command gets it; one
// without a value, empty or false is left out, as a flag left out. Worked out from the answers
// each time, so that going back to a question drops the defaults that followed from it.
export function walk(ARGS, answers) {
    const all = {}
    for (const [name, arg] of Object.entries(ARGS)) {
        if (name in answers) {
            all[name] = answers[name]
            continue
        }
        if (arg.when && !arg.when(all)) continue
        if (resolveValue(arg.ask, all) !== false) return { all, next: name }
        const value = resolveValue(arg.default, all)
        if (value !== undefined && value !== '' && value !== false) all[name] = value
    }
    return { all, next: null }
}

export function optionsOf(arg, answers) {
    return toOptions(resolveValue(arg.options, answers)).filter(
        (option) => !option.when || option.when(answers),
    )
}
