// The projects uno knows, kept in ~/.uno/projects.json, next to the credentials and the runtime that uno keeps there,
// as [{ path, id, title, opened }]: the folder of the project, the id and the title of its uno.config.json, and when the
// TUI last opened it. One entry per folder: two with the same id are a project and its copy.
//
// The id and the title are a copy: uno.config.json is the truth, and each time a project is remembered they are read
// from it again. uno create remembers the project it makes, and the TUI each one it opens. The recent projects of the
// start screen are the ones with opened, the last one first; taking one out of them forgets when it was opened, not the
// project, whose id its credentials are kept by.
//
// It was ~/.uno/recent.json, as [{ path, opened }], which the first read turns into this one.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const PROJECTS_FILE = join(homedir(), '.uno', 'projects.json')
const RECENT_FILE = join(homedir(), '.uno', 'recent.json')
// How many the start screen lists.
const RECENT = 10

// The id and the title of the uno.config.json of a folder, each undefined when it has none, or null when it has no
// uno.config.json or it cannot be read.
export function projectConfig(dir) {
    try {
        const { id, title } = JSON.parse(readFileSync(join(dir, 'uno.config.json'), 'utf8'))
        return {
            id: typeof id === 'string' && id ? id : undefined,
            title: typeof title === 'string' && title.trim() ? title.trim() : undefined,
        }
    } catch {
        return null
    }
}

// The name of a project, the title uno create saves in its uno.config.json, or null for one without it, created
// before, or whose config cannot be read.
export function projectName(dir) {
    return projectConfig(dir)?.title ?? null
}

// The list, or an empty one when there is none or it cannot be read.
export function readProjects() {
    if (!existsSync(PROJECTS_FILE) && existsSync(RECENT_FILE)) return migrate()
    try {
        const list = JSON.parse(readFileSync(PROJECTS_FILE, 'utf8'))
        return Array.isArray(list)
            ? list.filter((project) => typeof project?.path === 'string')
            : []
    } catch {
        return []
    }
}

// Adds a project, or updates it, with the id and the title of its uno.config.json, and with opened as now when opened
// is true. It goes first. Returns the list.
export function rememberProject(path, { opened = false } = {}) {
    const list = readProjects()
    const old = list.find((project) => project.path === path)
    const config = projectConfig(path) ?? {}
    const project = {
        path,
        ...(config.id ? { id: config.id } : {}),
        ...(config.title ? { title: config.title } : {}),
        ...(opened
            ? { opened: new Date().toISOString() }
            : old?.opened
              ? { opened: old.opened }
              : {}),
    }
    const updated = [project, ...list.filter((other) => other.path !== path)]
    write(updated)
    return updated
}

// The projects the TUI opened, the last one first, as many as the start screen lists.
export function recentProjects(list = readProjects()) {
    return list
        .filter((project) => project.opened)
        .sort((a, b) => Date.parse(b.opened) - Date.parse(a.opened))
        .slice(0, RECENT)
}

// Takes a project out of the recent ones: it forgets when it was opened, and the whole entry when the project has no
// id, which nothing is kept by, or its folder is gone. Returns the list.
export function forgetRecent(path) {
    const list = readProjects().flatMap((project) => {
        if (project.path !== path) return [project]
        if (!project.id || !existsSync(path)) return []
        const { opened, ...rest } = project
        return [rest]
    })
    write(list)
    return list
}

// Turns ~/.uno/recent.json into projects.json, with the id and the title of each project that is still there, and
// removes it.
function migrate() {
    let recent = []
    try {
        const list = JSON.parse(readFileSync(RECENT_FILE, 'utf8'))
        if (Array.isArray(list))
            recent = list.filter((project) => typeof project?.path === 'string')
    } catch {}
    const list = recent.map(({ path, opened }) => {
        const config = projectConfig(path) ?? {}
        return {
            path,
            ...(config.id ? { id: config.id } : {}),
            ...(config.title ? { title: config.title } : {}),
            ...(typeof opened === 'string' ? { opened } : {}),
        }
    })
    if (write(list)) rmSync(RECENT_FILE, { force: true })
    return list
}

// Written whole into another file that then takes its place, so that a command that reads it meanwhile never finds
// half of it. A list that cannot be written is left as it was, as uno works without: false then.
function write(list) {
    try {
        mkdirSync(dirname(PROJECTS_FILE), { recursive: true })
        const temporary = `${PROJECTS_FILE}.${process.pid}`
        writeFileSync(temporary, JSON.stringify(list, null, 4) + '\n')
        renameSync(temporary, PROJECTS_FILE)
    } catch {
        return false
    }
    return true
}
