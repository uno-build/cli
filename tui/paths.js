import { homedir } from "node:os"

const HOME = homedir()

// A path as the shell writes it, with ~ for the home folder: ~/projects/game.
export function tildePath(path) {
    return path === HOME || path.startsWith(HOME + "/") ? "~" + path.slice(HOME.length) : path
}

// A path dropped onto the terminal, which pastes it as the shell would take it: quoted, like
// '/My Certs/dist.p12', or with its spaces and symbols escaped, like /My\ Certs/dist.p12, sometimes as
// a file:// URL and with a space after it. Gives the path itself, with ~ for the home folder
// expanded. Text that is none of these comes back trimmed.
export function droppedPath(text) {
    let path = text.trim()
    const quoted = path.match(/^(['"])(.*)\1$/s)
    if (quoted) path = quoted[1] === "'" ? quoted[2].replace(/'\\''/g, "'") : quoted[2].replace(/\\(.)/g, "$1")
    else path = path.replace(/\\(.)/g, "$1")
    if (path.startsWith("file://")) {
        try {
            path = decodeURIComponent(new URL(path).pathname)
        } catch {}
    }
    if (path === "~" || path.startsWith("~/")) path = HOME + path.slice(1)
    return path
}
