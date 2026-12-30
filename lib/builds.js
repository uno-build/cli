// The history of the builds of a project: each build that uno build makes goes into a folder of its own,
// <dist>/builds/<id>, with what it made and its manifest, build.json, so that no build replaces an earlier one. The
// folder is the build: the history is what the folders of <dist>/builds have, and deleting one deletes that build.
//
// The id says when it started and its platform, like 20261203-141205-ios, -2 when another of that platform started in
// the same second, so that the folders sort as they were made. The manifest has the id, created, when it started, the
// platform, the status, built or failed, what the build was, like its distribution or its format, the commit of the
// project, when it is a git repository, with dirty when it had changes, and the result of the builder, its paths
// relative to the folder of the build when they are in it. A failed build has its error instead, and stays when it
// kept a log, so that it says why, its error event having its id too; one that fails before that, or that is
// cancelled, leaves nothing. uno builds lists them and deletes one.
//
// The builds of uno run go into <dist>/run instead, one of each kind, and are not part of the history.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { CommandError } from './output.js'

export const MANIFEST = 'build.json'

// The folder of the history of a project of root, whose uno.config.json has its dist.
export const buildsDir = (root, dist) => path.join(root, dist, 'builds')

// A date as the id has it: 20261203-141205, in the time of this computer.
function stamp(date) {
    const two = (n) => String(n).padStart(2, '0')
    return (
        `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-` +
        `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
    )
}

// The commit of the project, { sha, dirty }, or undefined out of a git repository or without git.
function commitOf(root) {
    const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    try {
        const sha = git(['rev-parse', 'HEAD']).trim()
        return { sha, dirty: git(['status', '--porcelain']).trim().length > 0 }
    } catch {
        return undefined
    }
}

// A value of a result with its paths relative to dir when they are in it, the others as they are.
function relativeIn(dir, value) {
    if (typeof value === 'string' && path.isAbsolute(value)) {
        const inside = path.relative(dir, value)
        return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? inside : value
    }
    if (Array.isArray(value)) return value.map((one) => relativeIn(dir, one))
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, relativeIn(dir, one)]))
    }
    return value
}

// The other way: the paths of a manifest, absolute again. Only the ones relativeIn made relative are relative.
function absoluteIn(dir, value, key) {
    if (typeof value === 'string' && PATH_KEYS.has(key) && !path.isAbsolute(value)) return path.join(dir, value)
    if (Array.isArray(value)) return value.map((one) => absoluteIn(dir, one, key))
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, absoluteIn(dir, one, name)]))
    }
    return value
}

// The keys of a result whose values are paths, as the builders give them.
const PATH_KEYS = new Set(['ipa', 'app', 'zip', 'dmg', 'pkg', 'aab', 'apk', 'dir', 'log', 'dsyms', 'path'])

// Writes the manifest of the build of dir, whole or not at all.
function writeManifest(dir, manifest) {
    const file = path.join(dir, MANIFEST)
    writeFileSync(`${file}.tmp`, `${JSON.stringify(manifest, null, 4)}\n`)
    renameSync(`${file}.tmp`, file)
}

// Whether dir has a log of the build, which says why it failed.
const hasLog = (dir) => existsSync(dir) && readdirSync(dir).some((file) => file.endsWith('.log'))

// Makes a build of the platform given in a folder of its own of the history of the project of root: build(dir) builds
// into dir and resolves to the result of the builder, which this resolves to, with its id. what is what the build is,
// like { target, configuration, distribution, signing }, which goes in the manifest, so that a failed one says it too.
export async function recordBuild(root, dist, platform, what, build) {
    const started = new Date()
    const parent = buildsDir(root, dist)
    mkdirSync(parent, { recursive: true })
    let id = `${stamp(started)}-${platform}`
    for (let n = 2; ; n++) {
        try {
            mkdirSync(path.join(parent, id))
            break
        } catch (error) {
            if (error.code !== 'EEXIST') throw error
            id = `${stamp(started)}-${platform}-${n}`
        }
    }
    const dir = path.join(parent, id)
    const base = { id, created: started.toISOString(), platform, ...what, commit: commitOf(root) }

    // Cancelled, like with Ctrl+C or from the TUI, it leaves nothing. What it runs gets the signal too, as a group.
    const cancel = (signal) => {
        rmSync(dir, { recursive: true, force: true })
        process.exit(signal === 'SIGINT' ? 130 : 143)
    }
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    try {
        const result = await build(dir)
        writeManifest(dir, { ...base, status: 'built', ...relativeIn(dir, result) })
        return { id, ...result }
    } catch (error) {
        if (hasLog(dir)) {
            const { log, errors } = error.details ?? {}
            writeManifest(dir, {
                ...base,
                status: 'failed',
                error: relativeIn(dir, { code: error.code ?? 'internal', message: error.message, log, errors }),
            })
            if (error instanceof CommandError) error.details = { ...error.details, id }
        } else {
            rmSync(dir, { recursive: true, force: true })
        }
        throw error
    } finally {
        process.off('SIGINT', cancel)
        process.off('SIGTERM', cancel)
    }
}

// The dist of the project of root, from its uno.config.json, or undefined.
function distOf(root) {
    try {
        const { dist } = JSON.parse(readFileSync(path.join(root, 'uno.config.json'), 'utf8'))
        return typeof dist === 'string' ? dist : undefined
    } catch {
        return undefined
    }
}

// The builds of the history of the project of root, newest first, as their manifests have them, with their paths
// absolute and folder, the folder of the build. A folder without a manifest, like one that builds now, is left out.
export function listBuilds(root = process.cwd()) {
    const dist = distOf(root)
    if (dist === undefined) return []
    const parent = buildsDir(root, dist)
    if (!existsSync(parent)) return []
    const builds = []
    for (const id of readdirSync(parent)) {
        const dir = path.join(parent, id)
        let manifest
        try {
            manifest = JSON.parse(readFileSync(path.join(dir, MANIFEST), 'utf8'))
        } catch {
            continue
        }
        builds.push({ ...absoluteIn(dir, manifest), folder: dir })
    }
    return builds.sort((a, b) => (b.created ?? '').localeCompare(a.created ?? '') || b.id.localeCompare(a.id))
}

// The newest build of the history of the project of root for which test holds, whose file key, like ipa, is still
// there, or undefined.
export function latestBuild(root, key, test) {
    return listBuilds(root).find(
        (build) => build.status === 'built' && typeof build[key] === 'string' && existsSync(build[key]) && test(build),
    )
}

// Deletes the build of the history of the project of root whose id is given, its folder and all it has, and returns
// to its folder; undefined when there is none, like a build that is not a folder of the history.
export function deleteBuild(root, id) {
    const dist = distOf(root)
    if (dist === undefined || !id || id !== path.basename(id) || id.startsWith('.')) return undefined
    const folder = path.join(buildsDir(root, dist), id)
    if (!existsSync(path.join(folder, MANIFEST))) return undefined
    rmSync(folder, { recursive: true, force: true })
    return folder
}

// The build of the history of the project of root whose id is given, as listBuilds gives it, or undefined.
export function findBuild(root, id) {
    return listBuilds(root).find((build) => build.id === id)
}

// The distributions of an iOS build for a device that install on one: not the App Store, which installs from TestFlight
// or the App Store only.
const INSTALLS_ON_DEVICES = ['app-development', 'ad-hoc', 'enterprise']

// Where the result of a build installs and runs, for uno run --build: { platform, file, kinds }, the file that installs,
// the .app, the .ipa, the .apk or the site, and the kinds of device that take it, none for the web, which opens in the
// browser; or { reason } when it installs nowhere, like an .aab, which only Google Play installs.
export function installTarget(build) {
    const target = (file, kinds) =>
        existsSync(file) ? { platform: build.platform, file, kinds } : { reason: 'Its file is no longer there.' }
    switch (build.platform) {
        case 'macos':
            if (build.distribution === 'app-store') return { reason: 'Use a local build to run a Mac App Store app on this Mac.' }
            return build.app ? target(build.app, []) : { reason: 'It has no .app.' }
        case 'web':
            return build.dir ? target(build.dir, []) : { reason: 'It has no site.' }
        case 'ios':
            if (build.target === 'simulator' && build.app) return target(build.app, ['simulator'])
            if (build.signing === 'unsigned') return { reason: 'It is unsigned: it installs nowhere until it is signed.' }
            if (build.ipa && INSTALLS_ON_DEVICES.includes(build.distribution)) return target(build.ipa, ['device'])
            return { reason: 'A build for the App Store installs from TestFlight or the App Store only.' }
        case 'android':
            if (build.aab) return { reason: 'An .aab installs from Google Play only: an .apk installs on a device.' }
            if (build.signing === 'unsigned') return { reason: 'It is unsigned: it installs nowhere until it is signed.' }
            return build.apk ? target(build.apk, ['emulator', 'device']) : { reason: 'It has no .apk.' }
        default:
            return { reason: `There is no platform ${build.platform}.` }
    }
}
