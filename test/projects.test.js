import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The list goes in ~/.uno of a home of its own, never in that of the user.
const home = mkdtempSync(join(tmpdir(), 'uno-projects-'))
process.env.HOME = home
const { PROJECTS_FILE, forgetRecent, projectName, readProjects, recentProjects, rememberProject } =
    await import('../lib/projects.js')
const { ago } = await import('../tui/lib/recent.js')
after(() => rmSync(home, { recursive: true, force: true }))
beforeEach(() => rmSync(join(home, '.uno'), { recursive: true, force: true }))

// A project folder with this uno.config.json.
function project(name, config) {
    const dir = join(home, name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'uno.config.json'), JSON.stringify(config))
    return dir
}

const recentPaths = () => recentProjects().map((project) => project.path)

test('the list is in ~/.uno/projects.json, and without it is empty', () => {
    assert.equal(PROJECTS_FILE, join(home, '.uno', 'projects.json'))
    assert.deepEqual(readProjects(), [])
})

test('a project remembered has the id and the title of its uno.config.json', () => {
    const dir = project('a', { id: 'id-a', title: ' Game A ' })
    rememberProject(dir)
    assert.deepEqual(readProjects(), [{ path: dir, id: 'id-a', title: 'Game A' }])
    writeFileSync(join(dir, 'uno.config.json'), JSON.stringify({ id: 'id-a', title: 'Renamed' }))
    rememberProject(dir)
    assert.equal(readProjects()[0].title, 'Renamed')
})

test('only the projects opened are recent, the last one first, with when they were opened', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((name) => project(name, { id: `id-${name}` }))
    rememberProject(a, { opened: true })
    rememberProject(b, { opened: true })
    rememberProject(c)
    rememberProject(a, { opened: true })
    assert.deepEqual(recentPaths(), [a, b])
    assert.ok(!Number.isNaN(Date.parse(recentProjects()[0].opened)))
    // Remembering it again without opening keeps when it was opened.
    rememberProject(b)
    assert.deepEqual(recentPaths(), [a, b])
})

test('the recent ones are the last 10, but the list keeps them all', () => {
    for (let i = 0; i < 12; i++)
        rememberProject(project(`p${i}`, { id: `id-${i}` }), { opened: true })
    assert.equal(recentProjects().length, 10)
    assert.equal(readProjects().length, 12)
})

test('taking a project out of the recent ones keeps it when it has an id', () => {
    const kept = project('kept', { id: 'id-kept' })
    const old = project('old', { title: 'Before ids' })
    rememberProject(kept, { opened: true })
    rememberProject(old, { opened: true })
    forgetRecent(kept)
    forgetRecent(old)
    assert.deepEqual(recentPaths(), [])
    assert.deepEqual(readProjects(), [{ path: kept, id: 'id-kept' }])
    // A folder that is gone goes too.
    forgetRecent(join(home, 'gone'))
    rememberProject(kept, { opened: true })
    rmSync(kept, { recursive: true })
    forgetRecent(kept)
    assert.deepEqual(readProjects(), [])
})

test('a file that cannot be read is an empty list, and the next project starts it again', () => {
    mkdirSync(join(home, '.uno'))
    writeFileSync(PROJECTS_FILE, '{ not json')
    assert.deepEqual(readProjects(), [])
    const dir = project('a', { id: 'id-a' })
    rememberProject(dir)
    assert.deepEqual(
        readProjects().map((project) => project.path),
        [dir],
    )
})

test('when a project was opened reads as words', () => {
    const now = Date.parse('2026-11-16T12:00:00Z')
    const opened = (minutes) => ago(new Date(now - minutes * 60_000).toISOString(), now)
    assert.deepEqual([0, 5, 59, 60, 23 * 60 + 59, 24 * 60, 3 * 24 * 60].map(opened), [
        'just now',
        '5 min ago',
        '59 min ago',
        '1 h ago',
        '23 h ago',
        'yesterday',
        '3 days ago',
    ])
    assert.equal(ago(undefined, now), '')
})

test('the name of a project is the title of its uno.config.json, or null without one', () => {
    const dir = mkdtempSync(join(home, 'project-'))
    assert.equal(projectName(dir), null)
    writeFileSync(join(dir, 'uno.config.json'), JSON.stringify({ version: '1.0.0' }))
    assert.equal(projectName(dir), null)
    writeFileSync(join(dir, 'uno.config.json'), JSON.stringify({ title: '  My Game ' }))
    assert.equal(projectName(dir), 'My Game')
    writeFileSync(join(dir, 'uno.config.json'), '{')
    assert.equal(projectName(dir), null)
})

test('a project whose folder is gone is left out of the list, unless it is recent', () => {
    const recent = project('recent', { id: 'id-recent' })
    const known = project('known', { id: 'id-known' })
    rememberProject(recent, { opened: true })
    rememberProject(known)
    rmSync(recent, { recursive: true })
    rmSync(known, { recursive: true })
    rememberProject(project('new', { id: 'id-new' }))
    // The start screen still lists the recent one, as not found, and takes it out from there.
    assert.deepEqual(
        readProjects().map((project) => project.id),
        ['id-new', 'id-recent'],
    )
    // One that falls out of the recent ones goes too.
    for (let i = 0; i < 10; i++)
        rememberProject(project(`p${i}`, { id: `id-${i}` }), { opened: true })
    assert.ok(!readProjects().some((project) => project.id === 'id-recent'))
})
