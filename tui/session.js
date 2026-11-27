// Every command of uno the TUI ran in this session, in the order they started: those of what
// runs and builds, of uno create, and the ones it runs to ask, like the lists of credentials or
// uno devices, which have no log of their own elsewhere. The bar at the bottom shows the one that
// goes on, and its panel the log of each (see CommandBar and SessionPanel). It lives in memory,
// for as long as the TUI.
import { EventEmitter } from "node:events"
import { basename } from "node:path"
import { useEffect, useState } from "react"

// Commands kept; past these, the oldest that ended are dropped.
const MAX_COMMANDS = 200

// commands: those of runner.js (see Command). Emits "change" when one starts or its status changes,
// not on each line: a command emits those itself.
class Session extends EventEmitter {
    commands = []

    add(command) {
        this.commands.push(command)
        while (this.commands.length > MAX_COMMANDS) {
            const ended = this.commands.findIndex((one) => !one.running)
            if (ended === -1) break
            this.commands.splice(ended, 1)
        }
        command.on("status", () => this.emit("change"))
        this.emit("change")
    }
}

export const session = new Session()
session.setMaxListeners(0)

// Renders again when `emitter` emits "change", at most every 50 ms, so that a chatty app does not
// redraw the screen on every line. Without one, it does nothing.
export function useChanges(emitter) {
    const [, setVersion] = useState(0)
    useEffect(() => {
        if (!emitter) return
        let timer = null
        const onChange = () => {
            timer ??= setTimeout(() => {
                timer = null
                setVersion((version) => version + 1)
            }, 50)
        }
        emitter.on("change", onChange)
        return () => {
            emitter.off("change", onChange)
            clearTimeout(timer)
        }
    }, [emitter])
}

// The commands of the session, for a component: it renders again when one starts or ends.
export function useSession() {
    useChanges(session)
    return [...session.commands]
}

// What tells a command from the others in the list, shorter than the command, whose whole is over
// its log: its words and the values of its flags, like credentials ios certificate list for uno
// credentials --platform ios --type certificate --action list. A flag without a value, or true, is
// its name; false or empty is left out, and a path is its name.
export function summaryOf(args) {
    const words = []
    const word = (value) => words.push(value.includes("/") ? basename(value) : value)
    for (let i = 1; i < args.length; i++) {
        const arg = String(args[i])
        if (!arg.startsWith("--")) {
            word(arg)
            continue
        }
        const next = args[i + 1] === undefined ? undefined : String(args[i + 1])
        if (next === undefined || next.startsWith("--") || next === "true") words.push(arg.slice(2))
        else if (next !== "false" && next !== "") word(next)
        if (next !== undefined && !next.startsWith("--")) i++
    }
    return words.join(" ")
}
