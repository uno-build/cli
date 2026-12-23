// Shows a file in the file manager of the system, selected in its folder: the Finder on macOS, the
// Explorer on Windows, and on Linux the file manager that answers FileManager1 over D-Bus, which
// Nautilus, Dolphin, Nemo, Caja and Thunar do, or else its folder, with xdg-open. Only from the
// desktop itself: over SSH, or on a Linux without a graphical session, there is none to show it on.
import { spawn } from "node:child_process"
import { dirname } from "node:path"
import { pathToFileURL } from "node:url"

export function canReveal({ platform = process.platform, env = process.env } = {}) {
    if (env.SSH_CONNECTION || env.SSH_TTY) return false
    if (platform === "darwin" || platform === "win32") return true
    return platform === "linux" && Boolean(env.DISPLAY || env.WAYLAND_DISPLAY)
}

// The commands that show file, in order: each is tried once the one before it fails.
// windowsVerbatimArguments: Explorer takes /select,"path" as it is, with the quotes, which Node
// would otherwise put around the whole argument.
export function revealCommands(file, platform = process.platform) {
    if (platform === "darwin") return [{ command: "open", args: ["-R", file] }]
    if (platform === "win32") {
        return [{ command: "explorer.exe", args: [`/select,"${file}"`], options: { windowsVerbatimArguments: true } }]
    }
    return [
        {
            command: "dbus-send",
            args: [
                "--session",
                "--print-reply",
                "--dest=org.freedesktop.FileManager1",
                "--type=method_call",
                "/org/freedesktop/FileManager1",
                "org.freedesktop.FileManager1.ShowItems",
                `array:string:${pathToFileURL(file).href}`,
                "string:",
            ],
        },
        { command: "xdg-open", args: [dirname(file)] },
    ]
}

// Shows file, without waiting for it, nor saying when it cannot: the link just does nothing.
// Explorer ends with 1 even once it showed it, so only a command that cannot start falls to the
// next on Windows.
export function reveal(file, platform = process.platform) {
    const tryFrom = ([{ command, args, options }, ...rest]) => {
        // Detached, so that what it opens outlives the terminal.
        const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true, ...options })
        let failed = false
        const next = () => {
            if (failed || rest.length === 0) return
            failed = true
            tryFrom(rest)
        }
        child.on("error", next)
        child.on("exit", (code) => code !== 0 && platform !== "win32" && next())
        child.unref()
    }
    tryFrom(revealCommands(file, platform))
}
