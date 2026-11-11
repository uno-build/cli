// Copies text to the clipboard of the system: with pbcopy on macOS, and else with OSC 52, the
// escape code that asks the terminal itself to copy, which most terminals understand.
import { spawn } from "node:child_process"

export function copyToClipboard(text) {
    if (process.platform === "darwin") {
        const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] })
        child.on("error", () => osc52(text))
        child.stdin.end(text)
        return
    }
    osc52(text)
}

function osc52(text) {
    process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`)
}
