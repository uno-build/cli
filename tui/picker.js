// The file chooser of the system, for the questions that take a path: a window of macOS, which
// osascript opens and waits on, and whose path it prints. The TUI only asks for it: over SSH there
// is no desktop to open it on, and elsewhere a path is still typed or dropped onto the terminal.
import { execFile } from "node:child_process"

// Whether the chooser can be opened here: on macOS, from its own desktop.
export const canPickFile = () => process.platform === "darwin" && !process.env.SSH_CONNECTION && !process.env.SSH_TTY

// A text inside the quotes of AppleScript.
const quoted = (text) => `"${String(text).replace(/[\\"]/g, "\\$&")}"`

// The script that asks for a file, or a folder with directory, with prompt as its title, opened in
// folder, and that prints its path. Leaves the choice to anything: a file of the wrong kind is told
// by the question itself.
export function pickFileScript({ prompt, folder, directory = false } = {}) {
    let script = `POSIX path of (choose ${directory ? "folder" : "file"}`
    if (prompt) script += ` with prompt ${quoted(prompt)}`
    if (folder) script += ` default location (POSIX file ${quoted(folder)})`
    return script + ")"
}

// The path of the file chosen, or null when the window is cancelled (osascript fails with -128)
// or cannot be opened.
export function pickFile(options) {
    return new Promise((resolve) =>
        execFile("osascript", ["-e", pickFileScript(options)], (error, stdout) =>
            resolve(error ? null : stdout.trim() || null),
        ),
    )
}
