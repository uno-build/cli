// The projects the TUI opened, the last one first, kept in ~/.uno/recent.json, next to the
// credentials and the runtime that uno keeps there, as [{ path, opened }]: the folder of the
// project and when it was last opened. The start screen lists them to open them again.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const RECENT_FILE = join(homedir(), ".uno", "recent.json")
const MAX = 10

// The list, or an empty one when there is none or it cannot be read: a list that is lost costs
// nothing but opening the projects again.
export function readRecent() {
    try {
        const list = JSON.parse(readFileSync(RECENT_FILE, "utf8"))
        return Array.isArray(list) ? list.filter((project) => typeof project?.path === "string") : []
    } catch {
        return []
    }
}

// Puts a project first, as opened now. Returns the list.
export function addRecent(path) {
    return write([{ path, opened: new Date().toISOString() }, ...readRecent().filter((project) => project.path !== path)])
}

// Takes a project out of the list. Returns the list.
export function removeRecent(path) {
    return write(readRecent().filter((project) => project.path !== path))
}

// The name of the project, the title uno create saves in its uno.config.json, or null for one without
// it, created before, or whose config cannot be read.
export function projectName(dir) {
    try {
        const { title } = JSON.parse(readFileSync(join(dir, "uno.config.json"), "utf8"))
        return typeof title === "string" && title.trim() ? title.trim() : null
    } catch {
        return null
    }
}

// When a project was opened, as the start screen says it: just now, 5 min ago, 3 h ago, yesterday,
// 4 days ago. Nothing for a time it cannot read.
export function ago(time, now = Date.now()) {
    const minutes = Math.floor((now - Date.parse(time)) / 60_000)
    if (!Number.isFinite(minutes)) return ""
    if (minutes < 1) return "just now"
    if (minutes < 60) return `${minutes} min ago`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours} h ago`
    const days = Math.floor(hours / 24)
    return days === 1 ? "yesterday" : `${days} days ago`
}

// Written whole into another file that then takes its place, so that a TUI that reads it meanwhile
// never finds half of it. A list that cannot be written is left as it was: the TUI works without.
function write(list) {
    list = list.slice(0, MAX)
    try {
        mkdirSync(dirname(RECENT_FILE), { recursive: true })
        const temporary = `${RECENT_FILE}.${process.pid}`
        writeFileSync(temporary, JSON.stringify(list, null, 4) + "\n")
        renameSync(temporary, RECENT_FILE)
    } catch {}
    return list
}
