import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { droppedPath } from '../tui/paths.js'

test('a dropped path loses the quotes and escapes of the terminal', () => {
    assert.equal(
        droppedPath('/Users/me/My\\ Certs/dist\\(1\\).p12 '),
        '/Users/me/My Certs/dist(1).p12',
    )
    assert.equal(droppedPath("'/Users/me/My Certs/dist.p12'"), '/Users/me/My Certs/dist.p12')
    assert.equal(droppedPath("'/Users/me/it'\\''s.p12'"), "/Users/me/it's.p12")
    assert.equal(droppedPath('"/Users/me/My Certs/a\\"b.p12"'), '/Users/me/My Certs/a"b.p12')
    assert.equal(droppedPath('file:///Users/me/My%20Certs/dist.p12'), '/Users/me/My Certs/dist.p12')
})

test('a typed path stays as it is, with ~ expanded', () => {
    assert.equal(droppedPath(' certificates/dist.p12 '), 'certificates/dist.p12')
    assert.equal(droppedPath('~/dist.p12'), `${homedir()}/dist.p12`)
    assert.equal(droppedPath(''), '')
})
