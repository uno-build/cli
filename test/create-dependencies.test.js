import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const create = join(import.meta.dirname, '../commands/create.js')
const peers = {
    three: '^0.187.0',
    '@types/three': '^0.187.0',
    react: '^19.3.1',
    'react-reconciler': '^0.34.0',
    '@types/react': '^19.3.0',
}

test('create can retry a failed lookup and keeps dependencies if npm install fails', (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'uno create-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const dir = join(cwd, 'my-game')
    const projects = join(cwd, '.uno', 'projects.json')
    const win = process.platform === 'win32'
    const PATH = win ? cwd + ';' + join(process.env.SystemRoot, 'System32') : cwd
    const npm = join(cwd, win ? 'npm.cmd' : 'npm')
    const run = () => spawnSync(process.execPath, [
        create, '--title', 'Space Race', '--dir', dir, '--engine', 'three', '--ui', 'react',
    ], {
        cwd, encoding: 'utf8',
        env: { ...process.env, HOME: cwd, USERPROFILE: cwd, PATH, UNO_OUTPUT: 'ndjson' },
    })

    writeFileSync(npm, win ? '@exit /b 1\r\n' : '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const lookup = run()
    assert.equal(lookup.status, 1, lookup.stderr)
    assert.match(lookup.stdout, /Could not resolve dependencies/)
    assert.equal(existsSync(dir), false)
    assert.equal(existsSync(projects), false)

    const json = JSON.stringify(peers)
    writeFileSync(npm, win
        ? `@echo off\r\nif not "%1"=="view" exit /b 1\r\necho ${json}\r\n`
        : `#!/bin/sh\n[ "$1" = view ] || exit 1\necho '${json}'\n`)
    const install = run()
    assert.equal(install.status, 1, install.stderr)
    assert.match(install.stdout, /npm install failed/)
    assert.equal(existsSync(projects), false)
    const config = JSON.parse(readFileSync(join(dir, 'uno.config.json'), 'utf8'))
    assert.deepEqual(config.window, { title: 'Space Race', width: 1280, height: 720, fullscreen: false })
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual({ ...pkg.dependencies, ...pkg.devDependencies }, peers)
    assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['@types/react', '@types/three'])
})
