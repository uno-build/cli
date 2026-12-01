import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useInput, useWindowSize } from "ink"
import { CommandError, check, toOptions } from "../../lib/args.js"
import { relative, sep } from "node:path"
import { droppedPath } from "../paths.js"
import { canPickFile, pickFile } from "../picker.js"
import { SCREEN_MARGIN, theme } from "../theme.js"
import { Button } from "./Button.jsx"
import { Frame } from "./Frame.jsx"
import { Sentence } from "./Sentence.jsx"
import { Select } from "./Select.jsx"

const resolveValue = (value, answers) => (typeof value === "function" ? value(answers) : value)

// The answers given, with the defaults of the questions never asked above the next one, and the
// next question: the first argument, in ARGS order, that is not answered, whose `when` holds and
// that is asked (see the ask property in lib/args.js). A question never asked takes its default,
// as on the command line, so that the questions below it see it, and its command gets it; one
// without a value, empty or false is left out, as a flag left out. Worked out from the answers
// each time, so that going back to a question drops the defaults that followed from it.
function walk(ARGS, answers) {
    const all = {}
    for (const [name, arg] of Object.entries(ARGS)) {
        if (name in answers) {
            all[name] = answers[name]
            continue
        }
        if (arg.when && !arg.when(all)) continue
        if (resolveValue(arg.ask, all) !== false) return { all, next: name }
        const value = resolveValue(arg.default, all)
        if (value !== undefined && value !== "" && value !== false) all[name] = value
    }
    return { all, next: null }
}

function optionsOf(arg, answers) {
    return toOptions(resolveValue(arg.options, answers)).filter((option) => !option.when || option.when(answers))
}

// The questions of a command, from its ARGS (see lib/args.js), one after the other, over the rest
// of the TUI: the ones answered stay above, with their answer, like on the command line. A
// question with options is a select; one without is a text, with its default in grey. Esc goes
// back a question, or closes the dialog from the first one. onSubmit gets the answers.
// title and note name the dialog and the command, like Run and uno run, in its first row: the
// dialog is a box over the screen, like the menus of pine, with nothing in its line, raised over
// it in the background of the panel of the logs (see Session.jsx), line and all. It is centred in
// the window wherever it is used, like position: fixed: it is drawn at the root of what Ink draws
// (see Fixed), so that no box around it moves it, nor cuts it with overflow="hidden".
// prepare: what a question needs before it is asked, by its name, as { text, run }: run, async,
// is called with the answers above it each time the dialog reaches it, with text and three dots
// meanwhile.
// A text question may have confirm, { text, run }, for what only takes an answer once something
// else says it holds, like Apple for an app id: run, async, is called with the answer, once it
// passes the checks of ARGS, and the answers above it, with text and three dots meanwhile, and
// gives true, or a message, shown under the answer, which stays to be changed and tried again.
// onLink: what a link of a danger or a warning opens, given its to (see Notice).
export function QuestionsDialog({ ARGS, title, note, prepare = {}, onSubmit, onCancel, onLink }) {
    const { columns, rows } = useWindowSize()
    const ref = useRef(null)
    const { height } = useBoxMetrics(ref)
    const [answers, setAnswers] = useState({})
    const [order, setOrder] = useState([])
    const [prepared, setPrepared] = useState(() => new Set())
    const [error, setError] = useState(null)
    const gutter = Math.max(...Object.values(ARGS).map((arg) => (arg.badge ?? "").length))

    // The current question, or why it cannot be asked: a command fails with a message, like uno
    // run when there is no simulator, and so does the dialog.
    const step = useMemo(() => {
        try {
            const { all, next: name } = walk(ARGS, answers)
            if (!name) return { done: true, all }
            if (prepare[name] && !prepared.has(name)) return { name, preparing: prepare[name].text, all }
            const arg = ARGS[name]
            const initial = resolveValue(arg.default, all)
            if (arg.options) return { name, options: optionsOf(arg, all), initial, all }
            return { name, text: true, initial: initial ?? "", placeholder: resolveValue(arg.placeholder, all), all }
        } catch (error) {
            return { failed: error instanceof CommandError ? error.message : String(error.message ?? error) }
        }
    }, [answers, prepared])

    useEffect(() => {
        if (step.done) onSubmit(step.all)
    }, [step.done])

    useEffect(() => {
        if (!step.preparing) return
        let cancelled = false
        prepare[step.name]
            .run(step.all)
            .then(() => !cancelled && setPrepared((set) => new Set(set).add(step.name)))
            .catch((error) => !cancelled && setError(error.message))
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

    const answer = (value) => {
        setAnswers({ ...answers, [step.name]: value })
        setOrder([...order, step.name])
    }

    const width = Math.max(0, Math.min(76, columns - SCREEN_MARGIN * 2 - 4))
    const failure = error ?? step.failed
    return (
        <Fixed>
            <Box
                ref={ref}
                position="absolute"
                width={width}
                left={Math.max(0, Math.floor((columns - width) / 2))}
                top={Math.max(0, Math.floor((rows - (height || 14)) / 2))}
            >
                <Frame
                    borderColor={theme.border.strong}
                    backgroundColor={theme.bg.raised}
                    lineBackground={theme.bg.raised}
                    flexGrow={1}
                >
                    <Box flexDirection="column" paddingX={2} paddingY={1} gap={1}>
                        <Box justifyContent="space-between" gap={2}>
                            <Text color={theme.text.primary} bold>
                                {title}
                            </Text>
                            <Text color={theme.text.tertiary}>{note}</Text>
                        </Box>

                        {order.map((name) => (
                            <Answered key={name} ARGS={ARGS} gutter={gutter} name={name} answers={step.all ?? answers} />
                        ))}

                        {failure ? (
                            <Text color={theme.status.danger}>{failure}</Text>
                        ) : step.done ? null : (
                            <Question onLink={onLink} ARGS={ARGS} gutter={gutter} name={step.name} placeholder={step.initial ? undefined : step.placeholder} answers={step.all}>
                                {step.preparing ? (
                                    <Dots text={step.preparing} />
                                ) : step.options ? (
                                    <Select key={step.name} options={step.options} initial={step.initial} onChoose={answer} />
                                ) : (
                                    <TextInput
                                        key={step.name}
                                        initial={step.initial}
                                        clean={ARGS[step.name].path ? droppedPath : ARGS[step.name].secret ? (text) => text : undefined}
                                        secret={ARGS[step.name].secret}
                                        browse={ARGS[step.name].path && canPickFile() ? resolveValue(ARGS[step.name].description, step.all) : null}
                                        folder={Boolean(ARGS[step.name].folder)}
                                        validate={(value) => check(step.name, ARGS[step.name], value, step.all)}
                                        confirm={
                                            ARGS[step.name].confirm && {
                                                text: ARGS[step.name].confirm.text,
                                                run: (value) => ARGS[step.name].confirm.run(value, step.all),
                                            }
                                        }
                                        onSubmit={answer}
                                    />
                                )}
                            </Question>
                        )}

                        <Text color={theme.text.tertiary}>
                            {!failure && step.options && (
                                <>
                                    <Text color={theme.text.secondary}>Enter</Text> choose ·{" "}
                                </>
                            )}
                            {!failure && step.text && (
                                <>
                                    <Text color={theme.text.secondary}>Enter</Text> accept ·{" "}
                                    {step.initial && (
                                        <>
                                            <Text color={theme.text.secondary}>Tab</Text> edit the default ·{" "}
                                        </>
                                    )}
                                    {ARGS[step.name].path && canPickFile() && (
                                        <>
                                            <Text color={theme.text.secondary}>Ctrl+O</Text> browse ·{" "}
                                        </>
                                    )}
                                </>
                            )}
                            <Text color={theme.text.secondary}>Esc</Text> {order.length === 0 ? "close" : "back"}
                        </Text>
                    </Box>
                </Frame>
            </Box>
        </Fixed>
    )
}

// What it is given, drawn at the root of what Ink draws instead of where it is, like position: fixed:
// a box in it with position="absolute" is placed from the top left of the window, and no box around
// where it is used cuts it, with overflow="hidden", nor goes over it. It is a portal of React into the
// root node, which a box of no size where it is used finds, and it is drawn after the rest, on top.
function Fixed({ children }) {
    const anchor = useRef(null)
    const [root, setRoot] = useState(null)
    useLayoutEffect(() => {
        let node = anchor.current
        while (node && node.nodeName !== "ink-root") node = node.parentNode
        setRoot(node ?? null)
    }, [])
    return (
        <>
            <Box ref={anchor} position="absolute" width={0} height={0} />
            {root && { $$typeof: Symbol.for("react.portal"), key: null, children, containerInfo: root, implementation: null }}
        </>
    )
}

// The badge of a question, right-aligned in a gutter as wide as the widest, as text with no fill,
// like the labels of pine: in the brand while it is asked, grey once answered.
function Badge({ ARGS, gutter, name, done }) {
    // With a capital, like every label of the TUI: platform → Platform.
    const badge = ARGS[name].badge ?? name
    const label = (badge.charAt(0).toUpperCase() + badge.slice(1)).padStart(gutter)
    return (
        <Text color={done ? theme.text.tertiary : theme.brand.text} bold={!done}>
            {` ${label} `}
        </Text>
    )
}

// The placeholder is an example, shown only when the default is empty, like on the command line.
// The question is a text, or a function of the answers above it that gives one. Under it go its
// danger, if any, in red, like what deleting something loses, and its warning, in yellow, like a
// secret that answering it writes out: each a text, or a function of the answers above it that
// gives one or nothing; or { parts }, a line with links in it (see Notice).
function Question({ ARGS, gutter, name, placeholder, answers, onLink, children }) {
    const arg = ARGS[name]
    const danger = resolveValue(arg.danger, answers ?? {})
    const warning = resolveValue(arg.warning, answers ?? {})
    return (
        <Box flexDirection="column">
            {/* A long question wraps in line with itself, right of its badge. */}
            <Box>
                <Box flexShrink={0}>
                    <Badge ARGS={ARGS} gutter={gutter} name={name} />
                </Box>
                <Box marginLeft={2} flexShrink={1}>
                    <Text>
                        <Text color={theme.text.primary} bold>
                            {resolveValue(arg.description, answers ?? {})}
                        </Text>
                        {placeholder && <Text color={theme.text.tertiary}> (e.g. {placeholder})</Text>}
                    </Text>
                </Box>
            </Box>
            {danger && (
                <Box marginLeft={gutter + 4}>
                    <Notice notice={danger} color={theme.status.danger} onLink={onLink} />
                </Box>
            )}
            {warning && (
                <Box marginLeft={gutter + 4}>
                    <Notice notice={warning} color={theme.status.warning} onLink={onLink} />
                </Box>
            )}
            <Box marginLeft={gutter + 4}>{children}</Box>
        </Box>
    )
}

// A danger or a warning of a question: a text, or { parts }, strings and links as { link, to }, which
// onLink opens, like Profiles in Credentials (see Sentence).
function Notice({ notice, color, onLink }) {
    if (typeof notice === "string") return <Text color={color}>{notice}</Text>
    return (
        <Sentence
            color={color}
            parts={notice.parts.map((part) =>
                typeof part === "string" ? part : { link: part.link, onPress: () => onLink?.(part.to) },
            )}
        />
    )
}

function Answered({ ARGS, gutter, name, answers }) {
    const arg = ARGS[name]
    const option = arg.options && optionsOf(arg, answers).find((option) => option.value === answers[name])
    return (
        <Text wrap="truncate-end">
            <Badge ARGS={ARGS} gutter={gutter} name={name} done />
            <Text color={theme.text.secondary}>
                {"  "}
                {arg.secret ? "••••••••" : (option?.label ?? answers[name])}
            </Text>
            {option?.hint && <Text color={theme.text.tertiary}> {option.hint}</Text>}
        </Text>
    )
}

// A line of text: empty, it shows the default in grey, which
// Enter takes and Tab writes into it to edit. Enter checks the value with validate, which gives
// true or a message, shown under it. secret shows dots instead of what is typed. clean, when given, turns the text into the value first, like
// a path dropped onto the terminal into the path. browse, the title of the file chooser of the
// system, gives it a Browse button under it, and Ctrl+O, which open the chooser: the file chosen
// is written in, relative to the folder of the TUI when it is in it, and taken as if typed.
// browse: the title of the window of the system that chooses a file, or a folder with folder, which
// Ctrl+O and Browse… open; null without one.
// confirm: { text, run } of the question (see QuestionsDialog), run once validate holds.
function TextInput({ initial, validate, confirm, onSubmit, clean = (text) => text.trim(), secret = false, browse = null, folder = false }) {
    const [value, setValue] = useState("")
    const [error, setError] = useState(null)
    const [picking, setPicking] = useState(false)
    const [confirming, setConfirming] = useState(false)
    // Gone, as by Esc while it confirms: what it hears after is left.
    const gone = useRef(false)
    useEffect(() => () => (gone.current = true), [])

    const submit = async (text) => {
        const result = validate(text)
        if (result !== true) return setError(result)
        if (!confirm) return onSubmit(text)
        setConfirming(true)
        setError(null)
        const confirmed = await confirm.run(text).catch((error) => error.message)
        if (gone.current) return
        setConfirming(false)
        if (confirmed === true) onSubmit(text)
        else {
            // Written in, so that it is changed rather than typed again.
            setValue(text)
            setError(confirmed)
        }
    }

    const pick = async () => {
        if (picking) return
        setPicking(true)
        const path = await pickFile({ prompt: browse, folder: process.cwd(), directory: folder })
        setPicking(false)
        if (!path) return
        const inside = relative(process.cwd(), path)
        const text = inside && !inside.startsWith(".." + sep) && inside !== ".." ? inside : path
        setValue(text)
        setError(null)
        submit(text)
    }

    useInput((input, key) => {
        if (picking || confirming) return
        if (browse && key.ctrl && input === "o") {
            pick()
            return
        }
        if (key.return) {
            submit(clean(value || initial))
            return
        }
        if (key.tab) {
            if (!value && initial) setValue(initial)
            return
        }
        if (key.backspace || key.delete) {
            setValue((value) => [...value].slice(0, -1).join(""))
            setError(null)
            return
        }
        if (key.escape || key.ctrl || key.meta || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return
        // Typed or pasted text, without line breaks.
        const typed = input.replace(/[\r\n\t\x00-\x1f\x7f]/g, "")
        if (!typed) return
        setValue((value) => value + typed)
        setError(null)
    })

    return (
        <Box flexDirection="column">
            {value ? (
                <Text>
                    <Text color={theme.text.primary}>{secret ? "•".repeat([...value].length) : value}</Text>
                    <Text inverse> </Text>
                </Text>
            ) : (
                <Text>
                    <Text inverse>{initial[0] ?? " "}</Text>
                    <Text color={theme.text.tertiary}>{initial.slice(1)}</Text>
                </Text>
            )}
            {confirming && <Dots text={confirm.text} />}
            {error && <Text color={theme.status.danger}>{error}</Text>}
            {browse && (
                <Box marginTop={1} gap={2}>
                    <Button label="Browse…" variant="tinted" focusable={false} disabled={picking} onPress={pick} />
                    {picking && <Dots text={`Choosing a ${folder ? "folder" : "file"} in the window of the system`} />}
                </Box>
            )}
        </Box>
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
