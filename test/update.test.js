import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import semver from 'semver'
import { checkForUpdate, installUpdate } from '../tui/lib/update.js'

const { name, version: current } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url)),
)
const latest = semver.inc(current, 'minor')

describe('checkForUpdate', () => {
    test('checks the latest tag of the scoped CLI package', async (t) => {
        const fetch = t.mock.method(globalThis, 'fetch', async () =>
            Response.json({ version: latest }),
        )
        assert.deepEqual(await checkForUpdate(), { current, latest })
        assert.equal(fetch.mock.callCount(), 1)
        const [url, options] = fetch.mock.calls[0].arguments
        assert.equal(url, 'https://registry.npmjs.org/@uno.build%2fcli/latest')
        assert.ok(options.signal instanceof AbortSignal)
    })

    test('ignores the same version, older versions and invalid responses', async (t) => {
        let response
        t.mock.method(globalThis, 'fetch', async () => response)
        for (const version of [current, '0.0.1', undefined, 'latest', '1.2.3; exit', '999.0.0\n']) {
            response = Response.json({ version })
            assert.equal(await checkForUpdate(), null)
        }
        response = Response.json({ version: latest }, { status: 503 })
        assert.equal(await checkForUpdate(), null)
        response = new Response('invalid json')
        assert.equal(await checkForUpdate(), null)
    })

    test('network errors and closing the TUI while waiting are silent', async (t) => {
        const controller = new AbortController()
        const fetch = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
            signal.throwIfAborted()
            throw new Error('offline')
        })
        assert.equal(await checkForUpdate(controller.signal), null)
        controller.abort()
        assert.ok(fetch.mock.calls[0].arguments[1].signal.aborted)
        assert.equal(await checkForUpdate(controller.signal), null)
    })
})

// A separate npm root per test. Nothing runs npm or writes to the real installation.
function fixture(t) {
    const base = mkdtempSync(join(tmpdir(), 'uno-update-'))
    t.after(() => rmSync(base, { recursive: true, force: true }))
    const root = join(base, 'node_modules')
    const dir = join(root, name)
    mkdirSync(dir, { recursive: true })
    const write = (version) =>
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }))
    write(current)
    return { base, root, dir, write }
}

describe('installUpdate', () => {
    test('installs exactly the version offered and verifies it on disk', async (t) => {
        const { root, dir, write } = fixture(t)
        const calls = []
        const npm = async (args) => {
            calls.push(args)
            if (args[0] === 'root') return root
            write(latest)
        }
        assert.equal(await installUpdate(latest, { dir, npm }), latest)
        assert.deepEqual(calls, [
            ['root', '-g'],
            ['install', '-g', `${name}@${latest}`],
        ])
    })

    test('does not replace another installation or an npm link', async (t) => {
        const { root, dir, base } = fixture(t)
        const other = join(base, 'other')
        mkdirSync(join(other, '@uno.build'), { recursive: true })
        const npm = async (args) => {
            assert.deepEqual(args, ['root', '-g'])
            return other
        }
        assert.equal(await installUpdate(latest, { dir, npm }), null)
        symlinkSync(join(root, name), join(other, name), 'junction')
        assert.equal(await installUpdate(latest, { dir, npm }), null)
    })

    test('a second session cannot downgrade an already updated CLI', async (t) => {
        const { root, dir, write } = fixture(t)
        const newer = semver.inc(latest, 'patch')
        write(newer)
        const npm = async (args) => {
            assert.deepEqual(args, ['root', '-g'])
            return root
        }
        assert.equal(await installUpdate(latest, { dir, npm }), newer)
    })

    test('rejects invalid targets before calling npm', async (t) => {
        const npm = t.mock.fn()
        for (const version of [current, 'latest', '2.0.0 && echo', null]) {
            await assert.rejects(installUpdate(version, { npm }), /Invalid update version/)
        }
        assert.equal(npm.mock.callCount(), 0)
    })

    test('reports failed installs, including a success code with no change', async (t) => {
        const { root, dir } = fixture(t)
        const npm = async ([command]) => {
            if (command === 'root') return root
            throw new Error('install failed')
        }
        await assert.rejects(installUpdate(latest, { dir, npm }), /install failed/)
        await assert.rejects(
            installUpdate(latest, { dir, npm: async () => root }),
            /did not install/,
        )
    })
})
