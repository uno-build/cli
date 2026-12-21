// The events of a command (see lib/output.js) as text for a terminal, for uno run by hand: the same
// lines as the log of the TUI (see events.js), in colours of the terminal (see lineText), written as they come. bin/uno.js
// uses it when stdout is a terminal, or with UNO_OUTPUT=human; anything else, like a pipe, an agent
// or the TUI, gets the NDJSON as it is.
import path from "node:path"
import { parseEvent } from "../../lib/output.js"
import { KIND_COLORS, eventLines, line, resultLines, shellQuote, stepLine } from "./events.js"
import { theme } from "./theme.js"

const RESET = "\x1b[0m"
// Up a line and clear it, to write a step that ended over the line of its start.
const OVERWRITE = "\x1b[1A\r\x1b[2K"

// Whether to paint: not with NO_COLOR, when it is not a terminal or on a dumb one.
export function useColor({ env = process.env, tty = process.stdout.isTTY } = {}) {
    return !env.NO_COLOR && Boolean(tty) && env.TERM !== "dumb"
}

// The colours of the TUI suit its dark background, and a terminal may be light or dark: its text
// keeps the colour of the terminal, what is less said is dim, and the statuses and links take the
// basic colours of ANSI, which the theme of each terminal makes readable on its background.
const ANSI = new Map([
    [theme.text.tertiary, "2"],
    [theme.text.disabled, "2"],
    [theme.status.success, "32"],
    [theme.status.warning, "33"],
    [theme.status.danger, "31"],
])
const LINK = "36"

// A line of events.js as text: each piece in the colour of ANSI of its own, or of the kind of the
// line, and the links in cyan.
export function lineText(shown, color) {
    if (!color) return shown.pieces.map((piece) => piece.text).join("")
    const base = KIND_COLORS[shown.kind]
    return shown.pieces
        .map((piece) => {
            const codes = [piece.href ? LINK : ANSI.get(piece.fg ?? base), piece.bold && "1"].filter(Boolean)
            return codes.length ? `\x1b[${codes.join(";")}m${piece.text}${RESET}` : piece.text
        })
        .join("")
}

// Takes the lines of stdout of "uno <args>", run in cwd, and writes them with write as text. A
// step is a line, … title as it starts, and ✔ title or ✖ title once it ends, with how long it
// took, over the line of its start when nothing came between; what goes on inside a step goes two
// spaces further in.
export function createPrinter({ args = [], cwd = process.cwd(), write, color = useColor() }) {
    const steps = new Map()
    // The step whose start is the last line written, which its end may write over.
    let lastStart = null

    const indentOf = (parent) => {
        const step = parent ? steps.get(parent) : null
        return step ? step.indent + "  " : ""
    }
    const print = (shown, indent = "", { over = false } = {}) => {
        const text = lineText(line(shown.kind, indent, ...shown.pieces), color)
        write(`${over ? OVERWRITE : ""}${text}\n`)
    }

    return function printLine(text) {
        const event = parseEvent(text)
        if (!event) {
            print(line("out", text))
            lastStart = null
            return
        }
        if (event.type === "step") {
            const step = steps.get(event.id)
            if (step && event.status !== "start") {
                const over = lastStart === event.id && color
                print(stepLine({ ...event, ms: Date.now() - step.started }), step.indent, { over })
                lastStart = null
                return
            }
            const indent = indentOf(event.parent)
            steps.set(event.id, { indent, started: Date.now() })
            print(stepLine(event), indent)
            lastStart = event.id
            return
        }
        const indent = indentOf(event.parent)
        const lines = event.type === "result" ? resultLines(args, event.data, cwd) : eventLines(event, cwd)
        for (const shown of lines) print(shown, indent)
        if (event.type === "result" && args[0] === "create" && event.data?.dir) {
            const relative = path.relative(cwd, event.data.dir)
            const dir = /^[~-]/.test(relative) ? `./${relative}` : relative
            const command = (text) => line("out", "  ", { text: "$", fg: theme.text.tertiary }, " ", text)
            print(line("out"))
            print(line("out", dir ? "Open your project folder and launch the uno TUI" : "Launch the uno TUI"))
            print(line("out"))
            if (dir) print(command(`cd ${shellQuote(dir)}`))
            print(command("uno"))
        }
        if (lines.length) lastStart = null
    }
}
