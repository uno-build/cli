import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ARGS } from '../commands/build/args.mjs'
import { parseFlags, resolveArgs } from '../lib/args.js'
import { buildApp } from '../commands/build/macos/app.mjs'
import { installTarget } from '../lib/builds.js'
import { builtFile, createBuildWorkflow, historyBuild } from '../tui/lib/build.js'
import { optionsOf, walk } from '../tui/lib/questions.js'

function resolve(...flags) {
    const argv = [...flags, '--config', 'package.json']
    return resolveArgs(ARGS, parseFlags(ARGS, { argv, command: 'build' }))
}

test('macOS defaults to local signing and still accepts --developer-id on its own', () => {
    assert.equal(resolve('macos').distribution, 'local')
    assert.equal(resolve('macos', '--developer-id', 'Studio').distribution, 'developer-id')
    assert.throws(() => resolve('macos', 'developer-id'), { code: 'missing_arg', message: /--developer-id/ })
    assert.throws(() => resolve('macos', 'local', '--developer-id', 'Studio'), { code: 'arg_not_applicable' })
    assert.throws(() => resolve('macos', 'ad-hoc'), { code: 'invalid_arg' })
    assert.throws(() => resolve('ios', 'local'), { code: 'invalid_arg' })
})

test('macOS asks for distribution before credentials and keeps iOS choices separate', () => {
    const { args, buildTarget } = createBuildWorkflow(process.cwd())
    const mac = { platform: 'macos' }
    const choices = (platform) => optionsOf(args.distribution, { platform }).map((item) => item.value)
    assert.equal(walk(args, mac).next, 'distribution')
    assert.deepEqual(choices('macos'), ['local', 'developer-id', 'app-store'])
    assert.deepEqual(choices('ios'), ['app-store', 'ad-hoc', 'app-development'])
    const local = walk(args, { ...mac, distribution: 'local' })
    assert.equal(local.next, null)
    assert.equal(buildTarget(local.all).type, 'Local')
    const direct = { ...mac, distribution: 'developer-id' }
    assert.equal(walk(args, direct).next, 'developer-id')
    const signed = { ...direct, 'developer-id': 'Studio' }
    assert.equal(walk(args, signed).next, 'notary-profile')
    const skip = walk(args, { ...signed, 'notary-profile': '' })
    assert.equal(skip.next, null)
    assert.ok(!buildTarget(skip.all).args.includes('--notary-profile'))
    assert.ok(buildTarget({ ...skip.all, 'notary-profile': 'release' }).args.includes('--notary-profile'))
})

test('macOS App Store matches Keychain identities by team and asks for a final app ID', { skip: process.platform === 'win32' }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'uno-mac-'))
    const path = process.env.PATH
    t.after(() => {
        process.env.PATH = path
        rmSync(dir, { recursive: true, force: true })
    })
    const security = join(dir, 'security')
    writeFileSync(security, `#!/bin/sh
echo '1) ${'A'.repeat(40)} "Apple Distribution: Studio (TEAM123456)"'
echo '2) ${'B'.repeat(40)} "Apple Distribution: Other (TEAM654321)"'
echo '3) ${'C'.repeat(40)} "Developer ID Application: Studio (TEAM123456)"'
if [ "$#" = 2 ]; then echo '4) ${'D'.repeat(40)} "3rd Party Mac Developer Installer: TEAM123456"'; fi
`, { mode: 0o755 })
    process.env.PATH = `${dir}:${path}`
    const project = join(dir, 'platforms/ios/App.xcodeproj')
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, 'project.pbxproj'), 'PRODUCT_BUNDLE_IDENTIFIER = "uno.build.game";')
    const execute = t.mock.fn()
    const { args, buildTarget } = createBuildWorkflow(dir, execute)
    const store = { platform: 'macos', distribution: 'app-store' }
    assert.equal(walk(args, store).next, 'team')
    assert.deepEqual(optionsOf(args.team, store).map((item) => item.value), ['TEAM123456'])
    assert.deepEqual(optionsOf(args['developer-id'], {}).map((item) => item.value), ['C'.repeat(40)])
    assert.equal(resolve('macos', 'app-store').team, 'TEAM123456')
    assert.throws(() => resolve('macos', 'app-store', '--team', 'TEAM654321'), { code: 'invalid_arg' })
    const selected = { ...store, team: 'TEAM123456' }
    assert.equal(walk(args, selected).next, 'app-id')
    await assert.rejects(buildApp(dir, {}, { store_team: optionsOf(args.team, store)[0] }, dir), { code: 'no_app_id' })
    await args['app-id'].confirm.run('com.example.game', selected)
    assert.deepEqual(execute.mock.calls[0].arguments[0], ['app-id', '--set', 'com.example.game', '--team', 'TEAM123456', '--dir', dir])
    const target = buildTarget(walk(args, { ...selected, 'app-id': 'com.example.game' }).all)
    assert.equal(target.type, 'Mac App Store')
    assert.equal(target.store, undefined)
    assert.ok(target.args.includes('TEAM123456'))
    assert.ok(!target.args.includes('--app-id'))
    writeFileSync(security, '#!/bin/sh\nexit 0\n')
    assert.throws(() => optionsOf(args.team, store), { code: 'signing_failed' })
})

test('macOS history reveals the distribution artifact and only runs local and direct builds', () => {
    const build = { platform: 'macos', status: 'built', app: 'Game.app', zip: 'Game.zip' }
    assert.equal(builtFile(historyBuild(build)), build.app)
    assert.equal(builtFile(historyBuild({ ...build, signing: 'developer-id' })), build.zip)
    const store = { ...build, distribution: 'app-store', pkg: 'Game.pkg' }
    assert.equal(builtFile(historyBuild(store)), store.pkg)
    assert.match(installTarget(store).reason, /local build/)
})
