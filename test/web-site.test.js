import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { linkSiteEntry } from '../commands/run/web-site.mjs'

test('Windows web site serves regular files and links asset directories', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'uno web-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const site = join(root, 'site')
    const assets = join(root, 'assets')
    const index = join(root, 'index.html')
    await mkdir(site)
    await mkdir(assets)
    await writeFile(index, 'first')
    await linkSiteEntry(index, join(site, 'index.html'), 'win32')
    await linkSiteEntry(assets, join(site, 'assets'), 'win32')

    assert.ok((await stat(join(site, 'index.html'))).isFile())
    await writeFile(index, 'updated')
    await writeFile(join(assets, 'new.txt'), 'asset')
    assert.equal(await readFile(join(site, 'index.html'), 'utf8'), 'updated')
    assert.equal(await readFile(join(site, 'assets', 'new.txt'), 'utf8'), 'asset')

    await rm(site, { recursive: true })
    assert.equal(await readFile(index, 'utf8'), 'updated')
    assert.equal(await readFile(join(assets, 'new.txt'), 'utf8'), 'asset')
})
