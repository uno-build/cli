// What the TUI runs: each target is a command of uno of its own, the same one types, with every
// question answered by flags, like "uno run --platform web" for the web, an iOS simulator or device, or an
// Android emulator or device, and "uno create" for a new project. Each in a process group of its
// own, with the lines of its events (see events.js).
// Stopping it sends SIGINT to the group, which is what Ctrl+C does in a terminal, so each one
// closes the way it is meant to: the web one closes its server, and the iOS and Android ones close
// the app.
import { execFile, spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import { fileURLToPath } from "node:url"
import { useEffect, useState } from "react"
import { parseEvent } from "../lib/output.js"
import { eventLines, line, resultLines, stepLine } from "./events.js"

const UNO = fileURLToPath(new URL("../bin/uno.js", import.meta.url))

// Lines kept for each target; older ones are dropped.
const MAX_LINES = 5000
// After SIGINT, how long a target has to close before SIGTERM, and then before SIGKILL.
const TERM_AFTER = 5000
const KILL_AFTER = 8000
// Escape codes, of colours or of cursor moves, which a tool may print and a log has no use for:
// the look of the lines is that of their events.
const ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

// A value as the shell takes it, for the command shown at the top of a log: My Game → 'My Game'.
function shellQuote(value) {
    const text = String(value)
    return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`
}

// Runs "uno <args>" to the end, in another process, so that the TUI does not freeze meanwhile, and
// resolves with its result and the warnings it gave, as { data, warnings }; it rejects with an Error
// of the message of its error event, with the event as its event. env: variables for it, like a
// password, which never goes in the arguments.
export function runUno(args, { env } = {}) {
    return new Promise((resolve, reject) => {
        execFile(
            process.execPath,
            [UNO, ...args],
            { maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...env } },
            (error, stdout) => {
                const events = stdout.split("\n").map(parseEvent).filter(Boolean)
                const result = events.find((event) => event.type === "result")
                const failed = events.find((event) => event.type === "error")
                const warnings = events.filter((event) => event.type === "warn")
                if (result) return resolve({ data: result.data, warnings })
                reject(Object.assign(new Error(failed?.message ?? error?.message ?? `uno ${args[0]} printed no result`), { event: failed }))
            },
        )
    })
}

// The devices of uno run for the platform, from "uno devices": it takes about a second.
export async function findDevices(platform) {
    return (await runUno(["devices", "--platform", platform])).data.devices
}

// A target is { key, label, detail, args, status, code, lines, result, error, started, ended }:
// started and ended are when it last started and closed, in ms since the epoch. status is
// running, stopping, stopped (by stop), exited (by itself, with code 0) or failed; lines are
// { pieces, plain, kind } (see events.js), plain being their text, which is what is selected and
// copied, and kind command, out, note, warn, success or error. result is the data of the result
// event of the command, and error its error event. Emits "change" whenever something changes.
export class Runner extends EventEmitter {
    // Every runner made, so that what they run dies with the TUI (see killAll).
    static all = new Set()

    constructor(cwd) {
        super()
        this.cwd = cwd
        this.targets = new Map()
        Runner.all.add(this)
    }

    get active() {
        return [...this.targets.values()].filter((target) => target.process)
    }

    // Runs "uno <args>" for the target, like ["run", "--platform", "web"], or runs it again when it is running.
    // env has variables for it on top of those of the TUI, like a password, which stays out of the
    // command line and of the log. before: the arguments of commands of uno to run first, in the
    // same log, each when the one before it ends well, like making the keystore a build signs with.
    // after: the ones to run next, the same way, like uploading the build; they run again with it.
    start({ key, label, detail, args, env, before = [], after = [] }) {
        const target = this.targets.get(key) ?? { key, lines: [] }
        Object.assign(target, { label, detail, args, env, before, after })
        this.targets.set(key, target)
        if (target.process) {
            target.restart = true
            this.stop(key)
            return
        }
        if (target.lines.length) this.#push(target, "", "note")

        target.status = "running"
        target.code = null
        target.stopping = false
        target.started = Date.now()
        target.ended = null
        target.result = null
        target.error = null
        target.queue = [...before, args, ...after]
        this.#spawn(target, target.queue.shift())
    }

    // Runs one command of the target, in its log.
    #spawn(target, args) {
        target.current = args
        // What runs before is done once it ran well: running the target again runs only its own.
        if (args === target.args) target.before = []
        target.steps = new Map()
        this.#push(target, `$ uno ${args.map(shellQuote).join(" ")}`, "command")

        // detached: a group of its own, so that the signals reach the runner and the tools it
        // runs, and so that Ctrl+C on the TUI does not reach them behind its back.
        const child = spawn(process.execPath, [UNO, ...args], {
            cwd: this.cwd,
            env: { ...process.env, ...target.env },
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
        })
        target.process = child
        this.#readLines(target, child.stdout, (line) => this.#line(target, line))
        this.#readLines(target, child.stderr, (line) => this.#push(target, line, "out"))
        child.on("error", (error) => this.#push(target, `Could not run uno: ${error.message}`, "error"))
        // close, not exit: it waits for the output, which the runner may still be printing.
        child.on("close", (code, signal) => this.#closed(target, code, signal))
        this.#changed()
    }

    stop(key) {
        const target = this.targets.get(key)
        const child = target?.process
        if (!child || target.stopping) return
        target.stopping = true
        target.status = "stopping"
        this.#signal(child, "SIGINT")
        target.timers = [
            setTimeout(() => this.#signal(child, "SIGTERM"), TERM_AFTER),
            setTimeout(() => this.#signal(child, "SIGKILL"), KILL_AFTER),
        ]
        this.#changed()
    }

    // Stops every target, and resolves once all of them closed.
    stopAll() {
        const closing = this.active.map((target) => new Promise((resolve) => target.process.once("close", resolve)))
        for (const target of this.active) {
            target.restart = false
            this.stop(target.key)
        }
        return Promise.all(closing)
    }

    // For when the TUI dies: there is no time to wait, so whatever is left gets SIGTERM.
    killAll() {
        for (const target of this.active) this.#signal(target.process, "SIGTERM")
    }

    #signal(child, signal) {
        try {
            process.kill(-child.pid, signal)
        } catch {
            // The group is gone already.
        }
    }

    #closed(target, code, signal) {
        for (const timer of target.timers ?? []) clearTimeout(timer)
        target.process = null
        // The next command, when the one before it ended well.
        if (!target.stopping && code === 0 && target.queue.length > 0) {
            this.#spawn(target, target.queue.shift())
            return
        }
        target.ended = Date.now()
        target.code = code
        if (target.stopping) {
            target.status = "stopped"
            this.#push(target, "Stopped", "note")
        } else if (code === 0) {
            target.status = "exited"
            this.#push(target, "Exited", "note")
        } else {
            target.status = "failed"
            // An error event says what went wrong already.
            if (signal) this.#push(target, `Ended by ${signal}`, "error")
            else if (!target.error) this.#push(target, `Failed with exit code ${code}`, "error")
        }
        if (target.restart) {
            target.restart = false
            this.start(target)
            return
        }
        this.#changed()
    }

    #readLines(target, stream, onLine) {
        let pending = ""
        stream.setEncoding("utf8")
        stream.on("data", (chunk) => {
            const lines = (pending + chunk).split("\n")
            pending = lines.pop()
            for (const text of lines) onLine(text)
            this.#changed()
        })
        stream.on("end", () => {
            if (pending) onLine(pending)
            pending = ""
        })
    }

    // A line of stdout: an event of the command (see lib/output.js), as the lines it shows, or
    // else a line as it is printed, like the output of a tool that is not an event.
    #line(target, text) {
        const event = parseEvent(text)
        if (!event) return this.#push(target, text, "out")
        if (event.type === "step") {
            // A step is one line, which changes when it ends, with how long it took since it started.
            const shown = target.steps.get(event.id)
            if (shown && event.status !== "start") {
                Object.assign(shown, this.#styled(stepLine({ ...event, ms: Date.now() - shown.started })))
            } else {
                target.steps.set(event.id, Object.assign(this.#add(target, stepLine(event)), { started: Date.now() }))
            }
            return
        }
        if (event.type === "result") {
            target.result = event.data
            for (const shown of resultLines(target.current[0], event.data, this.cwd)) this.#add(target, shown)
            return
        }
        if (event.type === "error") target.error = event
        for (const shown of eventLines(event)) this.#add(target, shown)
    }

    // Adds a line of text of a kind, and returns it.
    #push(target, text, kind) {
        // A line redrawn with \r, like a progress bar, shows as its last state.
        const clean = text.replace(ESCAPES, "").split("\r").at(-1).trimEnd()
        return this.#add(target, line(kind, clean))
    }

    // Adds a line of pieces (see events.js), and returns it, for a step to change it when it ends.
    #add(target, shown) {
        const added = this.#styled(shown)
        target.lines.push(added)
        if (target.lines.length > MAX_LINES) target.lines.splice(0, target.lines.length - MAX_LINES)
        return added
    }

    // plain is the text of its pieces, which is what is selected and copied.
    #styled({ kind, pieces }) {
        return { kind, pieces, plain: pieces.map((piece) => piece.text).join("") }
    }

    #changed() {
        this.emit("change")
    }
}

// The targets of a runner, for a component: it renders again when they change, at most every
// 50 ms, so that a chatty app does not redraw the screen on every line.
export function useTargets(runner) {
    const [, setVersion] = useState(0)
    useEffect(() => {
        let timer = null
        const onChange = () => {
            timer ??= setTimeout(() => {
                timer = null
                setVersion((version) => version + 1)
            }, 50)
        }
        runner.on("change", onChange)
        return () => {
            runner.off("change", onChange)
            clearTimeout(timer)
        }
    }, [runner])
    return [...runner.targets.values()]
}
