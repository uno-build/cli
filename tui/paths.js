import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, sep } from "node:path"
import { fileURLToPath } from "node:url"

const HOME = homedir()

// A path as the shell writes it, with ~ for the home folder: ~/projects/game, or ~\projects\game on Windows.
export function tildePath(path) {
    return path === HOME || path.startsWith(HOME + sep) ? "~" + path.slice(HOME.length) : path
}

// A path dropped onto the terminal, which pastes it as the shell would take it. On macOS and Linux: quoted, like
// '/My Certs/dist.p12', or with its spaces and symbols escaped, like /My\ Certs/dist.p12, sometimes as a file:// URL
// and with a space after it. On Windows, whose paths are written with \, which escapes nothing there: in double quotes
// when it has spaces, like "C:\My Certs\dist.p12". Gives the path itself, with ~ for the home folder expanded. Text
// that is none of these comes back trimmed.
export function droppedPath(text, platform = process.platform) {
    let path = text.trim()
    const quoted = path.match(/^(['"])(.*)\1$/s)
    if (platform === "win32") {
        if (quoted) path = quoted[2]
    } else if (quoted) {
        path = quoted[1] === "'" ? quoted[2].replace(/'\\''/g, "'") : quoted[2].replace(/\\(.)/g, "$1")
    } else {
        path = path.replace(/\\(.)/g, "$1")
    }
    if (path.startsWith("file://")) {
        try {
            path =
                platform === "win32"
                    ? fileURLToPath(path, { windows: true })
                    : decodeURIComponent(new URL(path).pathname)
        } catch {}
    }
    const tilde = path === "~" || path.startsWith("~/") || (platform === "win32" && path.startsWith("~\\"))
    if (tilde) path = HOME + path.slice(1)
    return path
}

// The id of the known folder Downloads of Windows, the name of its value in User Shell Folders.
const DOWNLOADS_ID = "{374DE290-123F-4565-9164-39C4925E467B}"
const SHELL_FOLDERS = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders"

// The folder of Downloads in what reg query prints of User Shell Folders, with its %variables% expanded from env, the
// ones of Windows, whose names have no case; or undefined when it is not there.
export function registryDownloads(output, env) {
    const line = output.split(/\r?\n/).find((text) => text.trim().startsWith(DOWNLOADS_ID))
    const value = line?.match(/REG_(?:EXPAND_)?SZ\s+(.+)$/)?.[1].trim()
    if (!value) return undefined
    const variable = (name) => env[Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase())]
    return value.replace(/%([^%]+)%/g, (whole, name) => variable(name) ?? whole)
}

// The folder of XDG_DOWNLOAD_DIR in the text of user-dirs.dirs, which names it in the language of the desktop, like
// "$HOME/Descargas", with $HOME expanded; or undefined when it does not say one, or says the home itself, which is
// how it says that there is none.
export function xdgDownloads(text, home) {
    const value = text.match(/^\s*XDG_DOWNLOAD_DIR\s*=\s*"([^"]*)"\s*$/m)?.[1]
    if (value === undefined) return undefined
    const folder = value.replace(/^\$HOME(?=\/|$)/, home).replace(/(.)\/+$/, "$1")
    return folder && folder !== home ? folder : undefined
}

// The folder of the downloads of the user, which the TUI offers to export to: ~/Downloads on macOS; on Windows the
// known folder Downloads, which the registry says, also when it was moved, or else %USERPROFILE%\Downloads, which is
// named so in every language; on Linux the one of the desktop, XDG_DOWNLOAD_DIR, in its language, like ~/Descargas.
// The home folder when it is not there, like on a server.
export function downloadsFolder({ platform = process.platform, env = process.env, home = HOME } = {}) {
    let folder
    if (platform === "win32") {
        const query = spawnSync("reg", ["query", SHELL_FOLDERS, "/v", DOWNLOADS_ID], { encoding: "utf8", windowsHide: true })
        if (query.status === 0) folder = registryDownloads(query.stdout, env)
    } else if (platform === "linux") {
        try {
            const config = env.XDG_CONFIG_HOME || join(home, ".config")
            folder = xdgDownloads(readFileSync(join(config, "user-dirs.dirs"), "utf8"), home)
        } catch {}
    }
    folder ??= join(home, "Downloads")
    return existsSync(folder) ? folder : home
}
