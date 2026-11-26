import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readRuntimeVersion } from '../commands/build/native.mjs'

const dirs = []
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

// A project with @uno.build/runtime installed at a version and declared with a range.
function project(installed, dependencies) {
    const root = mkdtempSync(join(tmpdir(), 'uno-runtime-'))
    dirs.push(root)
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies }))
    if (installed) {
        const dir = join(root, 'node_modules/@uno.build/runtime')
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: installed }))
    }
    return root
}

test('the installed version is the one of the runtime when it meets the range', () => {
    assert.equal(readRuntimeVersion(project('0.2.4', { '@uno.build/runtime': '^0.2.2' })), '0.2.4')
    assert.equal(
        readRuntimeVersion(project('0.5.0-beta.1', { '@uno.build/runtime': '^0.5.0-alpha' })),
        '0.5.0-beta.1',
    )
})

test('an installed version out of the range fails, as with an npm link', () => {
    assert.throws(
        () => readRuntimeVersion(project('0.5.0', { '@uno.build/runtime': '^0.2.2' })),
        (error) =>
            error.code === 'runtime_version_mismatch' &&
            error.details.installed === '0.5.0' &&
            error.details.range === '^0.2.2',
    )
})

test('a range that is not of versions is not checked', () => {
    assert.equal(
        readRuntimeVersion(project('0.5.0', { '@uno.build/runtime': 'file:../runtime' })),
        '0.5.0',
    )
})

test('a runtime that is not installed fails', () => {
    assert.throws(
        () => readRuntimeVersion(project(null, { '@uno.build/runtime': '^0.2.2' })),
        (error) => error.code === 'not_installed',
    )
})
