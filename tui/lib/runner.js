// What the TUI runs: each target is a command of uno of its own, the same one types, with every
// question answered by flags, like "uno run --platform web" for the web, an iOS simulator or device, or an
// Android emulator or device, and "uno create" for a new project. Each in a process group of its
// own, with the lines of its events (see events.js).
// Stopping it sends SIGINT to the group, which is what Ctrl+C does in a terminal, so each one
// closes the way it is meant to: the web one closes its server, and the iOS and Android ones close
// the app.
// Every command run, by a target or by runUno, goes in the session too (see session.js), with
// its own log.
import { spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import { fileURLToPath } from "node:url"
import { parseEvent } from "../../lib/output.js"
import { eventLines, line, resultLines, shellQuote, stepLine, treeLine } from "./events.js"
import { session } from "./session.js"

const UNO = fileURLToPath(new URL("../../bin/uno.js", import.meta.url))

// Lines kept for each target and each command; older ones are dropped.
const MAX_LINES = 5000
// After SIGINT, how long a target has to close before SIGTERM, and then before SIGKILL.
const TERM_AFTER = 5000
const KILL_AFTER = 8000
// Escape codes, of colours or of cursor moves, which a tool may print and a log has no use for:
// the look of the lines is that of their events.
const ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

// A line of text of a kind, as the lines of a log are (see events.js).
function textLine(text, kind) {
    // A line redrawn with \r, like a progress bar, shows as its last state.
    const clean = text.replace(ESCAPES, "").split("\r").at(-1).trimEnd()
    return styled(line(kind, clean))
}

// plain is the text of its pieces, which is what is selected and copied.
function styled({ kind, pieces }) {
    return { kind, pieces, plain: pieces.map((piece) => piece.text).join("") }
}

function keepLast(lines) {
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES)
}

// One command of uno, "uno <args>", run in another process with start(), and the lines of its log:
// the command, as $ uno …, those of its events, and how it ended when it did not end well. It goes
// in the session once it starts. text is the command as typed; status is running, stopping,
// stopped (by stop), exited (by itself, with code 0) or failed; started and ended are when, in ms
// since the epoch. result is the data of its result event, once gotResult; error its error event,
// and warnings its warn events; failure, how it failed without an error event, like Ended by
// SIGTERM. step is the title of the last step it started, like what it is doing, or what it was
// doing when it stopped. lines are { pieces, plain, kind } (see events.js).
// Emits "line" with each line added, "change" on anything, a line or a step that ends, "status"
// when it starts, stops or ends, and "close" once it ended, after its last line.
// env: variables for it on top of those of the TUI, like a password, which stays out of the
// command line and of the log. detached: in a process group of its own, for what the TUI stops
// (see Runner), so that the signals reach the tools it runs and Ctrl+C on the TUI does not reach
// them behind its back; the rest goes in that of the TUI, as before it had a log.
export class Command extends EventEmitter {
    static #ids = 0

    #child = null
    #detached
    #env
    #steps = new Map()
    #stopping = false
    #timers = []

    constructor({ args, cwd = process.cwd(), env, detached = false }) {
        super()
        this.id = ++Command.#ids
        this.args = args
        this.cwd = cwd
        this.text = `uno ${args.map(shellQuote).join(" ")}`
        this.lines = []
        this.status = "running"
        this.started = null
        this.ended = null
        this.code = null
        this.result = null
        this.gotResult = false
        this.error = null
        this.failure = null
        this.warnings = []
        this.step = null
        this.#env = env
        this.#detached = detached
    }

    get running() {
        return this.status === "running" || this.status === "stopping"
    }

    start() {
        this.started = Date.now()
        this.#push(`$ ${this.text}`, "command")
        const child = spawn(process.execPath, [UNO, ...this.args], {
            cwd: this.cwd,
            // NDJSON, the events this reads, whatever stdout is (see bin/uno.js).
            env: { ...process.env, ...this.#env, UNO_OUTPUT: "ndjson" },
            detached: this.#detached && process.platform !== "win32",
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
        })
        this.#child = child
        this.#readLines(child.stdout, (text) => this.#line(text))
        this.#readLines(child.stderr, (text) => this.#push(text, "out"))
        child.on("error", (error) => {
            this.failure = `Could not run uno: ${error.message}`
            this.#push(this.failure, "error")
            // One that did not start may not close.
            if (child.pid === undefined) this.#closed(null, null)
        })
        // close, not exit: it waits for the output, which the command may still be printing.
        child.on("close", (code, signal) => this.#closed(code, signal))
        session.add(this)
        this.#changed(true)
        return this
    }

    // SIGINT, like Ctrl+C, then SIGTERM and SIGKILL when it does not close.
    stop() {
        if (this.status !== "running" || !this.#child) return
        this.#stopping = true
        this.status = "stopping"
        this.#signal("SIGINT")
        this.#timers = [
            setTimeout(() => this.#signal("SIGTERM"), TERM_AFTER),
            setTimeout(() => this.#signal("SIGKILL"), KILL_AFTER),
        ]
        this.#changed(true)
    }

    // For when the TUI dies: there is no time to wait.
    kill() {
        if (this.running) this.#signal("SIGTERM")
    }

    #signal(signal) {
        if (!this.#child?.pid) return
        if (process.platform === "win32") {
            const killer = spawn("taskkill", ["/PID", String(this.#child.pid), "/T", "/F"], {
                stdio: "ignore",
                windowsHide: true,
            })
            killer.on("error", () => {
                try {
                    this.#child.kill()
                } catch {
                    // The process is gone already.
                }
            })
            return
        }
        try {
            if (this.#detached) process.kill(-this.#child.pid, signal)
            else this.#child.kill(signal)
        } catch {
            // The group is gone already.
        }
    }

    #closed(code, signal) {
        if (this.ended !== null) return
        for (const timer of this.#timers) clearTimeout(timer)
        this.ended = Date.now()
        this.code = code
        if (this.#stopping) {
            this.status = "stopped"
            this.#push("Stopped", "note")
        } else if (code === 0) {
            this.status = "exited"
        } else {
            this.status = "failed"
            // An error event, or a process that did not start, says what went wrong already.
            const said = this.error || this.failure
            if (signal || !said) {
                this.failure = signal ? `Ended by ${signal}` : `Failed with exit code ${code}`
                this.#push(this.failure, "error")
            }
        }
        this.#changed(true)
        this.emit("close")
    }

    #readLines(stream, onLine) {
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

    // Feeds one line of stdout into the log, turning NDJSON events into styled lines.
    ingest(text) {
        this.#line(text)
    }

    // A line of stdout: an event of the command (see lib/output.js), as the lines it shows, or
    // else a line as it is printed, like the output of a tool that is not an event.
    #line(text) {
        const event = parseEvent(text)
        if (!event) return this.#push(text, "out")
        if (event.type === "step") {
            // A step is one line, which changes when it ends, with how long it took since it started.
            const node = this.#steps.get(event.id)
            if (node && event.status !== "start") {
                node.base[0] = stepLine({ ...event, ms: Date.now() - node.started })
                this.#refreshNode(node)
            } else {
                const parent = event.parent ? (this.#steps.get(event.parent) ?? null) : null
                const created = this.#addNode(parent, [stepLine(event)], {
                    id: event.id,
                    started: Date.now(),
                })
                this.#steps.set(event.id, created)
                this.step = event.title
            }
            return
        }
        if (event.type === "result") {
            this.result = event.data
            this.gotResult = true
            for (const shown of resultLines(this.args, event.data, this.cwd)) this.#add(shown)
            return
        }
        if (event.type === "error") this.error = event
        if (event.type === "warn") this.warnings.push(event)
        const parent = event.parent ? (this.#steps.get(event.parent) ?? null) : null
        this.#addNode(parent, eventLines(event, this.cwd))
    }

    #addNode(parent, base, extra = {}) {
        const node = { parent, base, lines: [], children: [], ...extra }
        if (parent) {
            const previous = parent.children.at(-1)
            parent.children.push(node)
            const [ancestors, last] = this.#treePosition(node)
            node.lines = base.map((shown, index) => this.#add(treeLine(shown, ancestors, last, index > 0)))
            if (previous) this.#refreshSubtree(previous)
        } else {
            node.lines = base.map((shown) => this.#add(shown))
        }
        return node
    }

    #treePosition(node) {
        const ancestors = []
        let current = node.parent
        while (current?.parent) {
            ancestors.unshift(current.parent.children.at(-1) === current)
            current = current.parent
        }
        return [ancestors, node.parent.children.at(-1) === node]
    }

    #refreshNode(node) {
        if (!node.parent) {
            for (let i = 0; i < node.base.length; i++) Object.assign(node.lines[i], styled(node.base[i]))
            return
        }
        const [ancestors, last] = this.#treePosition(node)
        for (let i = 0; i < node.base.length; i++) {
            Object.assign(node.lines[i], styled(treeLine(node.base[i], ancestors, last, i > 0)))
        }
    }

    #refreshSubtree(node) {
        this.#refreshNode(node)
        for (const child of node.children) this.#refreshSubtree(child)
    }

    #push(text, kind) {
        return this.#add(textLine(text, kind))
    }

    // Adds a line of pieces (see events.js), and returns it, for a step to change it when it ends.
    #add(shown) {
        const added = styled(shown)
        this.lines.push(added)
        keepLast(this.lines)
        this.emit("line", added)
        return added
    }

    #changed(status = false) {
        if (status) this.emit("status")
        this.emit("change")
    }
}

// Runs "uno <args>" to the end, in another process, so that the TUI does not freeze meanwhile, and
// resolves with its result and the warnings it gave, as { data, warnings }; it rejects with an Error
// of the message of its error event, with the event as its event. env: variables for it, like a
// password, which never goes in the arguments. cwd: the folder it runs in, that of the TUI by default.
// Its log is in the session.
export function runUno(args, { env, cwd } = {}) {
    return new Promise((resolve, reject) => {
        const command = new Command({ args, env, cwd })
        command.once("close", () => {
            if (command.gotResult) return resolve({ data: command.result, warnings: command.warnings })
            const message =
                command.error?.message ??
                command.failure ??
                (command.status === "stopped" ? "Stopped" : `uno ${args[0]} printed no result`)
            reject(Object.assign(new Error(message), { event: command.error }))
        })
        command.start()
    })
}

// The devices of uno run for the platform, from "uno devices": it takes about a second.
export async function findDevices(platform) {
    return (await runUno(["devices", "--platform", platform])).data.devices
}

// A target is { key, label, detail, args, status, code, lines, started, ended, command, commands }:
// started and ended are when it last started and closed, in ms since the epoch. status is running,
// stopping, stopped (by stop), exited (by itself, with code 0) or failed; lines are those of its
// commands (see Command), one after the other, and how each run of it ended. command is the one
// running, if any, and commands those of its last run, in order, the last being the one running
// or the one it ended on. Emits "change" whenever something changes.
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
        return [...this.targets.values()].filter((target) => target.command)
    }

    // Runs "uno <args>" for the target, like ["run", "--platform", "web"], or runs it again when it is running.
    // env has variables for it on top of those of the TUI, like a password, which stays out of the
    // command line and of the log. before: the arguments of commands of uno to run first, in the
    // same log, each when the one before it ends well, like making the keystore a build signs with.
    // more: anything else the screen keeps with the target, like what was asked to build it.
    /** @param {{key: string, label: string, detail: string, args: string[], env?: Record<string, string>, before?: string[][], [field: string]: unknown}} target */
    start({ key, label, detail, args, env, before = [], ...more }) {
        const target = this.targets.get(key) ?? { key, lines: [] }
        Object.assign(target, more, { label, detail, args, env, before })
        this.targets.set(key, target)
        if (target.command) {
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
        target.commands = []
        target.queue = [...before, args]
        this.#spawn(target, target.queue.shift())
    }

    // Runs one command of the target, in its log: its lines are those of the command, the same ones.
    #spawn(target, args) {
        // What runs before is done once it ran well: running the target again runs only its own.
        if (args === target.args) target.before = []
        const command = new Command({ args, cwd: this.cwd, env: target.env, detached: true })
        target.command = command
        target.commands.push(command)
        command.on("line", (shown) => this.#add(target, shown))
        command.on("change", () => this.#changed())
        // Stopped by stop, or from the panel of the session, which stops the command itself.
        command.on("status", () => {
            if (command.status !== "stopping" || target.stopping) return
            target.stopping = true
            target.status = "stopping"
        })
        command.once("close", () => this.#closed(target, command))
        command.start()
    }

    // Forgets a target that does not run, like a build that was deleted: it is no longer in targets.
    forget(key) {
        if (this.targets.get(key)?.command) return
        if (this.targets.delete(key)) this.#changed()
    }

    stop(key) {
        const target = this.targets.get(key)
        if (!target?.command || target.stopping) return
        target.command.stop()
    }

    // Stops every target, and resolves once all of them closed.
    stopAll() {
        const closing = this.active.map((target) => new Promise((resolve) => target.command.once("close", resolve)))
        for (const target of this.active) {
            target.restart = false
            this.stop(target.key)
        }
        return Promise.all(closing)
    }

    // For when the TUI dies: there is no time to wait, so whatever is left gets SIGTERM.
    killAll() {
        for (const target of this.active) target.command.kill()
    }

    #closed(target, command) {
        target.command = null
        // The next command, when the one before it ended well.
        if (!target.stopping && command.status === "exited" && target.queue.length > 0) {
            this.#spawn(target, target.queue.shift())
            return
        }
        target.ended = Date.now()
        target.code = command.code
        // The command says already when it was stopped or failed.
        target.status = target.stopping ? "stopped" : command.status
        if (target.status === "exited") this.#push(target, "Exited", "note")
        if (target.restart) {
            target.restart = false
            this.start(target)
            return
        }
        this.#changed()
    }

    // A line of the target alone, like how a run of it ended.
    #push(target, text, kind) {
        this.#add(target, textLine(text, kind))
    }

    #add(target, shown) {
        target.lines.push(shown)
        keepLast(target.lines)
    }

    #changed() {
        this.emit("change")
    }
}
