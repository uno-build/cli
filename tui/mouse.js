// Mouse support for Ink, which has none: Ink never turns on mouse reporting, and it drops
// the mouse sequences it receives. Here the terminal is asked for mouse events (SGR mode),
// and Ink is given a stdin of its own, which takes those sequences out of the input,
// turns them into events, and passes everything else (the keyboard) on to Ink untouched.
import { EventEmitter } from "node:events"
import { Readable } from "node:stream"
import { createContext, useContext, useEffect, useRef } from "react"
import { measureElement } from "ink"

// 1000: press and release · 1002: motion while a button is held · 1003: any motion (hover)
// 1006: SGR encoding, with no limit on the column and the row
const ENABLE = "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h"
const DISABLE = "\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l"

// ESC [ < button ; column ; row M (press, motion) or m (release)
const SEQUENCE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g
// The start of a sequence that the next chunk will finish
const PARTIAL = /\x1b(\[(<[\d;]*)?)?$/

const BUTTONS = ["left", "middle", "right", "none"]

function parse(code, column, row, final) {
    const event = {
        x: column - 1,
        y: row - 1,
        shift: Boolean(code & 4),
        meta: Boolean(code & 8),
        ctrl: Boolean(code & 16),
    }
    if (code & 64) return { ...event, type: code & 1 ? "wheelDown" : "wheelUp", button: "none" }

    const button = BUTTONS[code & 3]
    if (code & 32) return { ...event, type: button === "none" ? "move" : "drag", button }
    return { ...event, type: final === "m" ? "up" : "down", button }
}

export function createMouseInput({ stdin = process.stdin, stdout = process.stdout } = {}) {
    const events = new EventEmitter()
    events.setMaxListeners(0)
    let pending = ""

    const input = new Readable({ read() {} })
    // Ink only reads a stream as a keyboard when it is a TTY that can go into raw mode.
    input.isTTY = true
    input.setRawMode = (mode) => {
        stdin.setRawMode(mode)
        return input
    }
    input.ref = () => (stdin.ref(), input)
    input.unref = () => (stdin.unref(), input)

    const onData = (chunk) => {
        let text = pending + chunk.toString("utf8")
        pending = ""

        let rest = ""
        let last = 0
        for (const match of text.matchAll(SEQUENCE)) {
            rest += text.slice(last, match.index)
            last = match.index + match[0].length
            events.emit("mouse", parse(Number(match[1]), Number(match[2]), Number(match[3]), match[4]))
        }
        rest += text.slice(last)

        // Hold back a sequence cut in two by the chunks, unless it is a lone Escape key.
        const partial = rest.match(PARTIAL)
        if (partial && partial[0] !== "\x1b") {
            pending = partial[0]
            rest = rest.slice(0, partial.index)
        }
        if (rest) input.push(rest)
    }

    let enabled = false
    const disable = () => {
        if (!enabled) return
        enabled = false
        stdout.write(DISABLE)
        stdin.off("data", onData)
        stdin.pause()
        process.off("exit", disable)
    }
    const enable = () => {
        if (enabled) return
        enabled = true
        stdin.on("data", onData)
        stdout.write(ENABLE)
        // If the process dies without unmounting, the terminal must not keep sending mouse sequences.
        process.on("exit", disable)
    }

    return { stdin: input, events, enable, disable }
}

export const MouseContext = createContext(null)

// Calls `handler` with every mouse event: { type, button, x, y, shift, meta, ctrl, consumed }.
// type is down, up, drag, move, wheelUp or wheelDown; x and y are 0-based terminal cells.
// consumed: what heard it first took it, like a click on what is selected, which copies it (see
// Selectable), and what it fell on, like a button, lets it be. first: it hears every event before
// the handlers without it.
export function useMouse(handler, { first = false } = {}) {
    const events = useContext(MouseContext)
    const handlerRef = useRef(handler)
    handlerRef.current = handler

    useEffect(() => {
        if (!events) return
        const listener = (event) => handlerRef.current(event)
        if (first) events.prependListener("mouse", listener)
        else events.on("mouse", listener)
        return () => events.off("mouse", listener)
    }, [events])
}

// Whether a mouse event falls inside the box of `ref`. Ink measures from the top of what it
// draws, which in the alternate screen is the top of the terminal. The offset of scrolled
// ancestors is not included, so this is only right for boxes outside a ScrollView.
export function isInside(ref, { x, y }) {
    if (!ref.current) return false
    const box = measureElement(ref.current)
    return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
}

export function boxOf(ref) {
    return ref.current ? measureElement(ref.current) : null
}
