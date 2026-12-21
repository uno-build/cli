// The file chooser of the system, for the questions that take a path: a window of the desktop, which a command opens
// and waits on, and whose path it prints. On macOS the one of osascript; on Windows the one of .NET, which
// powershell.exe opens; on Linux the one of zenity, of GNOME, or else the one of kdialog, of KDE. The TUI only asks
// for it from the desktop itself: over SSH there is none to open it on, nor on a Linux without a graphical session or
// without either of them, and a path is still typed or dropped onto the terminal.
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { delimiter, join } from "node:path"

// The commands of Linux that open the chooser, in order.
const LINUX_CHOOSERS = ["zenity", "kdialog"]

// Whether a command is in the PATH of env.
function inPath(command, env) {
    return (env.PATH ?? "").split(delimiter).some((dir) => dir && existsSync(join(dir, command)))
}

// Whether the chooser can be opened here: from the desktop itself, and on Linux from a graphical session, with zenity
// or kdialog.
export function canPickFile({ platform = process.platform, env = process.env } = {}) {
    if (env.SSH_CONNECTION || env.SSH_TTY) return false
    if (platform === "darwin" || platform === "win32") return true
    if (platform !== "linux" || !(env.DISPLAY || env.WAYLAND_DISPLAY)) return false
    return LINUX_CHOOSERS.some((command) => inPath(command, env))
}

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

// A text inside the single quotes of PowerShell, which take a quote doubled.
const powershellQuoted = (text) => `'${String(text).replace(/'/g, "''")}'`

// The script of PowerShell that asks for a file, or a folder with directory, with prompt as its title, opened in
// folder, and that prints its path, in UTF-8, so that a name in any language comes whole. Its window is owned by one
// that is never shown and stays over the others, so that it does not open behind the terminal.
export function windowsPickScript({ prompt, folder, directory = false } = {}) {
    const lines = [
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
        "Add-Type -AssemblyName System.Windows.Forms",
        "$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }",
    ]
    if (directory) {
        lines.push("$dialog = New-Object System.Windows.Forms.FolderBrowserDialog")
        if (prompt) lines.push(`$dialog.Description = ${powershellQuoted(prompt)}`)
        if (folder) lines.push(`$dialog.SelectedPath = ${powershellQuoted(folder)}`)
        lines.push("if ($dialog.ShowDialog($owner) -eq 'OK') { $dialog.SelectedPath }")
    } else {
        lines.push("$dialog = New-Object System.Windows.Forms.OpenFileDialog")
        if (prompt) lines.push(`$dialog.Title = ${powershellQuoted(prompt)}`)
        if (folder) lines.push(`$dialog.InitialDirectory = ${powershellQuoted(folder)}`)
        lines.push("if ($dialog.ShowDialog($owner) -eq 'OK') { $dialog.FileName }")
    }
    return lines.join("; ")
}

// The commands that open the chooser on the platform, in order: each is tried once the one before it cannot start.
export function pickCommands({ prompt, folder, directory = false } = {}, platform = process.platform) {
    if (platform === "darwin") return [{ command: "osascript", args: ["-e", pickFileScript({ prompt, folder, directory })] }]
    if (platform === "win32") {
        const script = windowsPickScript({ prompt, folder, directory })
        return [{ command: "powershell.exe", args: ["-NoProfile", "-STA", "-Command", script] }]
    }
    return [
        {
            command: "zenity",
            args: [
                "--file-selection",
                ...(directory ? ["--directory"] : []),
                ...(prompt ? [`--title=${prompt}`] : []),
                // With a / at the end, the folder it opens in.
                ...(folder ? [`--filename=${folder.replace(/\/*$/, "/")}`] : []),
            ],
        },
        {
            command: "kdialog",
            args: [directory ? "--getexistingdirectory" : "--getopenfilename", folder || ".", ...(prompt ? ["--title", prompt] : [])],
        },
    ]
}

// The path chosen, or null when the window is cancelled, which its command says by failing, or cannot be opened. A
// command that cannot start, like a zenity that is not there, gives way to the next one; one cancelled does not, so
// that no second window opens.
export function pickFile(options, platform = process.platform) {
    return new Promise((resolve) => {
        const tryFrom = ([{ command, args }, ...rest]) =>
            execFile(command, args, { windowsHide: true, signal: options?.signal }, (error, stdout) => {
                if (error?.code === "ENOENT" && rest.length > 0) return tryFrom(rest)
                resolve(error ? null : stdout.trim() || null)
            })
        tryFrom(pickCommands(options, platform))
    })
}
