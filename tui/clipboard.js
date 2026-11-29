// Copies text to the clipboard of the system: with pbcopy on macOS, and else with OSC 52, the
// escape code that asks the terminal itself to copy, which most terminals understand. Each copy is
// said by the bar at the bottom of the TUI, whatever copied it (see CommandBar), which hears copies,
// and so is that something is selected, to say how to copy it (see holdSelection).
// said: what the bar says, Copied unless told otherwise, like the lines of a log.
import { spawn } from "node:child_process"
import { EventEmitter } from "node:events"

export const copies = new EventEmitter()

export function copyToClipboard(text, said = "Copied") {
    if (process.platform === "darwin") {
        const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] })
        child.on("error", () => osc52(text))
        child.stdin.end(text)
    } else osc52(text)
    copies.emit("copy", said)
}

// Who holds a selection not copied yet, like the screen or a log: copies emits "selection" with
// whether anyone does, each time that changes. holds: whether who does now.
const holders = new Set()
export function holdSelection(who, holds) {
    const before = holders.size > 0
    if (holds) holders.add(who)
    else holders.delete(who)
    if (before !== holders.size > 0) copies.emit("selection", holders.size > 0)
}

function osc52(text) {
    process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`)
}
