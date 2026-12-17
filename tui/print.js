// The events of a command (see lib/output.js) as text for a terminal, for uno run by hand: the same
// lines as the log of the TUI (see events.js), in its colours, written as they come. bin/uno.js
// uses it when stdout is a terminal, or with UNO_OUTPUT=human; anything else, like a pipe, an agent
// or the TUI, gets the NDJSON as it is.
import { parseEvent } from "../lib/output.js"
import { KIND_COLORS, eventLines, line, resultLines, stepLine } from "./events.js"
import { palette } from "./theme.js"

const RESET = "\x1b[0m"
// Up a line and clear it, to write a step that ended over the line of its start.
const OVERWRITE = "\x1b[1A\r\x1b[2K"

// How a terminal takes colours: none with NO_COLOR or when it is not a terminal, 24 bits when
// COLORTERM says so, like VS Code, and else the 256 of xterm, like Terminal.app.
export function colorDepth({ env = process.env, tty = process.stdout.isTTY } = {}) {
    if (env.NO_COLOR || !tty || env.TERM === "dumb") return 0
    return /^(truecolor|24bit)$/i.test(env.COLORTERM ?? "") ? 24 : 8
}

// The nearest of the 6×6×6 cube of the 256 colours of xterm, or of its 24 greys.
function ansi256([r, g, b]) {
    if (r === g && g === b) {
        if (r < 8) return 16
        if (r > 248) return 231
        return 232 + Math.round(((r - 8) / 247) * 24)
    }
    const level = (value) => Math.round((value / 255) * 5)
    return 16 + 36 * level(r) + 6 * level(g) + level(b)
}

function fgCode(hex, depth) {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
    return depth === 24 ? `\x1b[38;2;${rgb.join(";")}m` : `\x1b[38;5;${ansi256(rgb)}m`
}

// A line of events.js as text: each piece in its colour, or that of the kind of the line, and the
// links in the blue of the TUI.
export function lineText(shown, depth) {
    if (!depth) return shown.pieces.map((piece) => piece.text).join("")
    const base = KIND_COLORS[shown.kind]
    return shown.pieces
        .map((piece) => {
            const color = piece.href ? palette.blue : (piece.fg ?? base)
            const codes = `${color ? fgCode(color, depth) : ""}${piece.bold ? "\x1b[1m" : ""}`
            return codes ? `${codes}${piece.text}${RESET}` : piece.text
        })
        .join("")
}

// Takes the lines of stdout of "uno <args>", run in cwd, and writes them with write as text. A
// step is a line, … title as it starts, and ✔ title or ✖ title once it ends, with how long it
// took, over the line of its start when nothing came between; what goes on inside a step goes two
// spaces further in.
export function createPrinter({ args = [], cwd = process.cwd(), write, depth = colorDepth() }) {
    const steps = new Map()
    // The step whose start is the last line written, which its end may write over.
    let lastStart = null

    const indentOf = (parent) => {
        const step = parent ? steps.get(parent) : null
        return step ? step.indent + "  " : ""
    }
    const print = (shown, indent = "", { over = false } = {}) => {
        const text = lineText(line(shown.kind, indent, ...shown.pieces), depth)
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
                const over = lastStart === event.id && Boolean(depth)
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
        if (lines.length) lastStart = null
    }
}
