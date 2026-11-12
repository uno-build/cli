// What the TUI runs: each target is a command of uno of its own, the same one types, with every
// question answered by flags, like "uno run web" for the web, an iOS simulator or device, or an
// Android emulator or device, and "uno create" for a new project. Each in a process group of its
// own, with the lines it prints.
// Stopping it sends SIGINT to the group, which is what Ctrl+C does in a terminal, so each one
// closes the way it is meant to: the web one closes its server, and the iOS and Android ones close
// the app.
import { execFile, spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import { fileURLToPath } from "node:url"
import { useEffect, useState } from "react"

const UNO = fileURLToPath(new URL("../bin/uno.js", import.meta.url))
const DEVICES = new URL("../commands/run/devices.mjs", import.meta.url).href

// Lines kept for each target; older ones are dropped.
const MAX_LINES = 5000
// After SIGINT, how long a target has to close before SIGTERM, and then before SIGKILL.
const TERM_AFTER = 5000
const KILL_AFTER = 8000
// Escape codes but colours, like cursor moves, which a log has no use for. Colours (SGR, ESC [ … m)
// stay: the commands print them with FORCE_COLOR, and LogView draws them (see ansi.js).
const ESCAPES = /\x1b\[(?![0-9;]*m)[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const COLORS = /\x1b\[[0-9;]*m/g

// A value as the shell takes it, for the command shown at the top of a log: My Game → 'My Game'.
function shellQuote(value) {
    const text = String(value)
    return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`
}

// The devices of uno run for the platform, looked up in another process: it takes about a second,
// and the lookup blocks, which would freeze the TUI.
export function findDevices(platform) {
    const script = `import { devicesOf } from ${JSON.stringify(DEVICES)}; process.stdout.write(JSON.stringify(devicesOf(${JSON.stringify(platform)})))`
    return new Promise((resolve, reject) => {
        execFile(process.execPath, ["--input-type=module", "-e", script], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
            if (error) reject(error)
            else resolve(JSON.parse(stdout))
        })
    })
}

// A target is { key, label, detail, args, status, code, lines }: status is running, stopping,
// stopped (by stop), exited (by itself, with code 0) or failed; lines are { text, plain, kind }:
// text with its colour codes, plain without them, and kind being command, out, note or error. Emits "change" whenever something changes.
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

    // Runs "uno <args>" for the target, like ["run", "web"], or runs it again when it is running.
    start({ key, label, detail, args }) {
        const target = this.targets.get(key) ?? { key, lines: [] }
        Object.assign(target, { label, detail, args })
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
        this.#push(target, `$ uno ${args.map(shellQuote).join(" ")}`, "command")

        // detached: a group of its own, so that the signals reach the runner and the tools it
        // runs, and so that Ctrl+C on the TUI does not reach them behind its back.
        const child = spawn(process.execPath, [UNO, ...args], {
            cwd: this.cwd,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
            // In colour, though they print to a pipe (see supportsColor of commands/bundle/shared.mjs).
            env: { ...process.env, FORCE_COLOR: "1" },
        })
        target.process = child
        this.#readLines(target, child.stdout)
        this.#readLines(target, child.stderr)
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
        target.code = code
        if (target.stopping) {
            target.status = "stopped"
            this.#push(target, "Stopped", "note")
        } else if (code === 0) {
            target.status = "exited"
            this.#push(target, "Exited", "note")
        } else {
            target.status = "failed"
            this.#push(target, signal ? `Ended by ${signal}` : `Failed with exit code ${code}`, "error")
        }
        if (target.restart) {
            target.restart = false
            this.start(target)
            return
        }
        this.#changed()
    }

    #readLines(target, stream) {
        let pending = ""
        stream.setEncoding("utf8")
        stream.on("data", (chunk) => {
            const lines = (pending + chunk).split("\n")
            pending = lines.pop()
            for (const line of lines) this.#push(target, line, "out")
            this.#changed()
        })
        stream.on("end", () => {
            if (pending) this.#push(target, pending, "out")
            pending = ""
        })
    }

    #push(target, text, kind) {
        // A line redrawn with \r, like a progress bar, shows as its last state.
        const clean = text.replace(ESCAPES, "").split("\r").at(-1).trimEnd()
        // plain is the text without colours, which is what is selected and copied.
        target.lines.push({ text: clean, plain: clean.replace(COLORS, ""), kind })
        if (target.lines.length > MAX_LINES) target.lines.splice(0, target.lines.length - MAX_LINES)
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
