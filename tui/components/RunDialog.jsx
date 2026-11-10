import { useEffect, useMemo, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useInput, useWindowSize } from "ink"
import { ARGS, setIosDevices } from "../../commands/run/args.mjs"
import { CommandError } from "../../lib/args.js"
import { toOptions } from "../../lib/prompt.js"
import { findIosDevices } from "../runner.js"
import { theme } from "../theme.js"
import { Frame } from "./Frame.jsx"
import { Select } from "./Select.jsx"

// What some questions need before they are asked, looked up without blocking the TUI: the
// devices take about a second. Looked up each time the dialog opens, so that an iPhone plugged
// in meanwhile shows.
const PREPARE = {
    device: { text: "Looking for simulators and devices", run: async () => setIosDevices(await findIosDevices()) },
}

const GUTTER = Math.max(...Object.values(ARGS).map((arg) => (arg.badge ?? "").length))
const resolveValue = (value, answers) => (typeof value === "function" ? value(answers) : value)

// The next question of uno run for these answers: the first argument, in ARGS order, that is
// not answered, whose `when` holds and that is asked. A question of free text, which uno run
// has none of, is not asked here: it takes its default.
function nextQuestion(answers) {
    for (const [name, arg] of Object.entries(ARGS)) {
        if (name in answers) continue
        if (arg.when && !arg.when(answers)) continue
        if (resolveValue(arg.ask, answers) === false) continue
        if (!arg.options) continue
        return name
    }
    return null
}

function optionsOf(name, answers) {
    return toOptions(resolveValue(ARGS[name].options, answers)).filter((option) => !option.when || option.when(answers))
}

// The questions of uno run, one after the other, over the rest of the TUI: the ones answered
// stay above, with their answer, like on the command line. Enter chooses, Esc goes back a
// question, or closes the dialog from the first one. onSubmit gets the answers.
export function RunDialog({ onSubmit, onCancel }) {
    const { columns, rows } = useWindowSize()
    const ref = useRef(null)
    const { height } = useBoxMetrics(ref)
    const [answers, setAnswers] = useState({})
    const [order, setOrder] = useState([])
    const [prepared, setPrepared] = useState(() => new Set())
    const [error, setError] = useState(null)

    // The current question and its options, or why it cannot be asked: uno run fails with a
    // message, like when there is no simulator, and so does the dialog.
    const step = useMemo(() => {
        try {
            const name = nextQuestion(answers)
            if (!name) return { done: true }
            if (PREPARE[name] && !prepared.has(name)) return { name, preparing: PREPARE[name].text }
            const options = optionsOf(name, answers)
            const initial = resolveValue(ARGS[name].default, answers)
            return { name, options, initial }
        } catch (error) {
            return { failed: error instanceof CommandError ? error.message : String(error.message ?? error) }
        }
    }, [answers, prepared])

    useEffect(() => {
        if (step.done) onSubmit(answers)
    }, [step.done])

    useEffect(() => {
        if (!step.preparing) return
        let cancelled = false
        PREPARE[step.name]
            .run()
            .then(() => !cancelled && setPrepared((set) => new Set(set).add(step.name)))
            .catch((error) => !cancelled && setError(`Could not look for devices: ${error.message}`))
        return () => {
            cancelled = true
        }
    }, [step.name, step.preparing])

    const back = () => {
        if (order.length === 0) return onCancel()
        const last = order.at(-1)
        setOrder(order.slice(0, -1))
        setAnswers(Object.fromEntries(Object.entries(answers).filter(([name]) => name !== last)))
        setError(null)
    }

    useInput((_input, key) => {
        if (key.escape) back()
    })

    const choose = (value) => {
        setAnswers({ ...answers, [step.name]: value })
        setOrder([...order, step.name])
    }

    const width = Math.min(76, columns - 4)
    const failure = error ?? step.failed
    return (
        <Box
            ref={ref}
            position="absolute"
            width={width}
            left={Math.max(0, Math.floor((columns - width) / 2))}
            top={Math.max(0, Math.floor((rows - (height || 14)) / 2))}
        >
            <Frame
                title="RUN"
                right="uno run"
                titleColor={theme.text.primary}
                borderColor={theme.border.strong}
                backgroundColor={theme.bg.overlay}
                lineBackground={theme.bg.overlay}
                flexGrow={1}
            >
                <Box flexDirection="column" paddingX={2} paddingY={1} gap={1}>
                    {order.map((name) => (
                        <Answered key={name} name={name} answers={answers} />
                    ))}

                    {failure ? (
                        <Text color={theme.status.danger}>{failure}</Text>
                    ) : step.preparing ? (
                        <Question name={step.name}>
                            <Dots text={step.preparing} />
                        </Question>
                    ) : step.options ? (
                        <Question name={step.name}>
                            <Select key={step.name} options={step.options} initial={step.initial} onChoose={choose} />
                        </Question>
                    ) : null}

                    <Text color={theme.text.tertiary}>
                        {!failure && step.options && (
                            <>
                                <Text color={theme.text.secondary}>enter</Text> choose ·{" "}
                            </>
                        )}
                        <Text color={theme.text.secondary}>esc</Text> {order.length === 0 || failure ? "close" : "back"}
                    </Text>
                </Box>
            </Frame>
        </Box>
    )
}

// The badge of a question, right-aligned in a gutter as wide as the widest, like lib/style.js
// does on the command line: grey while it is asked, green once answered.
function Badge({ name, done }) {
    const label = (ARGS[name].badge ?? name).padStart(GUTTER)
    return (
        <Text
            backgroundColor={done ? theme.status.successBg : theme.border.strong}
            color={done ? theme.status.success : theme.text.primary}
        >
            {` ${label} `}
        </Text>
    )
}

function Question({ name, children }) {
    return (
        <Box flexDirection="column">
            <Text>
                <Badge name={name} />
                <Text color={theme.text.primary} bold>
                    {"  "}
                    {ARGS[name].description}
                </Text>
            </Text>
            <Box marginLeft={GUTTER + 4}>{children}</Box>
        </Box>
    )
}

function Answered({ name, answers }) {
    const option = optionsOf(name, answers).find((option) => option.value === answers[name])
    return (
        <Text wrap="truncate-end">
            <Badge name={name} done />
            <Text color={theme.text.secondary}>
                {"  "}
                {option?.label ?? answers[name]}
            </Text>
            {option?.hint && <Text color={theme.text.tertiary}> {option.hint}</Text>}
        </Text>
    )
}

// Text with three dots that come and go, while something is looked up.
function Dots({ text }) {
    const [count, setCount] = useState(0)
    useEffect(() => {
        const timer = setInterval(() => setCount((count) => (count + 1) % 4), 300)
        return () => clearInterval(timer)
    }, [])
    return (
        <Text color={theme.text.tertiary}>
            {text}
            {".".repeat(count)}
        </Text>
    )
}
