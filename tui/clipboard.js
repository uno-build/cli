// Copies text to the clipboard of the system: with pbcopy on macOS, and else with OSC 52, the
// escape code that asks the terminal itself to copy, which most terminals understand. Each copy is
// said by the bar at the bottom of the TUI, whatever copied it (see CommandBar), which hears copies.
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

function osc52(text) {
    process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`)
}
