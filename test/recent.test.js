import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The list goes in ~/.uno of a home of its own, never in that of the user.
const home = mkdtempSync(join(tmpdir(), 'uno-recent-'))
process.env.HOME = home
const { RECENT_FILE, addRecent, ago, readRecent, removeRecent } = await import('../tui/recent.js')
after(() => rmSync(home, { recursive: true, force: true }))

const paths = () => readRecent().map((project) => project.path)

test('the list is in ~/.uno/recent.json', () => {
    assert.equal(RECENT_FILE, join(home, '.uno', 'recent.json'))
})

test('without a file the list is empty', () => {
    assert.deepEqual(readRecent(), [])
})

test('a project opened goes first, once, with when it was opened', () => {
    addRecent('/projects/a')
    addRecent('/projects/b')
    addRecent('/projects/a')
    assert.deepEqual(paths(), ['/projects/a', '/projects/b'])
    assert.ok(!Number.isNaN(Date.parse(readRecent()[0].opened)))
})

test('the list keeps the last 10', () => {
    for (let i = 0; i < 12; i++) addRecent(`/projects/${i}`)
    assert.equal(readRecent().length, 10)
    assert.equal(paths()[0], '/projects/11')
})

test('a project taken out leaves the others in their order', () => {
    removeRecent('/projects/10')
    assert.deepEqual(paths().slice(0, 2), ['/projects/11', '/projects/9'])
    assert.ok(!paths().includes('/projects/10'))
})

test('a file that cannot be read is an empty list, and the next project starts it again', () => {
    writeFileSync(RECENT_FILE, '{ not json')
    assert.deepEqual(readRecent(), [])
    addRecent('/projects/a')
    assert.deepEqual(JSON.parse(readFileSync(RECENT_FILE, 'utf8')).map((project) => project.path), ['/projects/a'])
})

test('when a project was opened reads as words', () => {
    const now = Date.parse('2026-11-16T12:00:00Z')
    const opened = (minutes) => ago(new Date(now - minutes * 60_000).toISOString(), now)
    assert.deepEqual(
        [0, 5, 59, 60, 23 * 60 + 59, 24 * 60, 3 * 24 * 60].map(opened),
        ['just now', '5 min ago', '59 min ago', '1 h ago', '23 h ago', 'yesterday', '3 days ago'],
    )
    assert.equal(ago(undefined, now), '')
})

test('the name of a project is the title of its uno.config.json, or null without one', async () => {
    const { projectName } = await import('../tui/recent.js')
    const dir = mkdtempSync(join(home, 'project-'))
    assert.equal(projectName(dir), null)
    writeFileSync(join(dir, 'uno.config.json'), JSON.stringify({ version: '1.0.0' }))
    assert.equal(projectName(dir), null)
    writeFileSync(join(dir, 'uno.config.json'), JSON.stringify({ title: '  My Game ' }))
    assert.equal(projectName(dir), 'My Game')
    writeFileSync(join(dir, 'uno.config.json'), '{')
    assert.equal(projectName(dir), null)
})
