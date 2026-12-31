import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { parseFlags, resolveArgs } from '../lib/args.js'
import { installTarget } from '../lib/builds.js'
import { optionsOf, walk } from '../tui/lib/questions.js'

// The credential store reads the home directory at module load time.
const home = mkdtempSync(join(tmpdir(), 'uno-mac-credentials-'))
const original_home = process.env.HOME
const original_profile = process.env.USERPROFILE
process.env.HOME = home
process.env.USERPROFILE = home
after(() => {
    if (original_home === undefined) delete process.env.HOME
    else process.env.HOME = original_home
    if (original_profile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = original_profile
    rmSync(home, { recursive: true, force: true })
})
const { ARGS } = await import('../commands/build/args.mjs')
const { appIcon, buildApp, hostSources } = await import('../commands/build/macos/app.mjs')
const { storePairs } = await import('../commands/build/macos/sign.mjs')
const { ARGS: CREDENTIALS } = await import('../commands/credentials/args.mjs')
const { certificatePlatforms, certificateTeams, createCertificateArgs } =
    await import('../tui/lib/credentials.js')
const { builtFile, createBuildWorkflow, historyBuild } = await import('../tui/lib/build.js')

function resolve(...flags) {
    const argv = [...flags, '--config', 'package.json']
    return resolveArgs(ARGS, parseFlags(ARGS, { argv, command: 'build' }))
}

test('macOS prefers its own icon, then the iOS app icon, then the uno template', () => {
    const root = join(home, 'icons')
    const ios = join(root, 'platforms/ios/Assets.xcassets/AppIcon.appiconset')
    const mac = join(root, 'platforms/macos')
    assert.equal(appIcon(root), join(import.meta.dirname, '../templates/base/platforms/macos/icon.png'))
    mkdirSync(ios, { recursive: true })
    writeFileSync(join(ios, 'icon-1024.png'), '')
    assert.equal(appIcon(root), join(ios, 'icon-1024.png'))
    mkdirSync(mac)
    writeFileSync(join(mac, 'icon.png'), '')
    assert.equal(appIcon(root), join(mac, 'icon.png'))
})

test('macOS compiles the sources next to main.mm, or the uno template without one', () => {
    const root = join(home, 'sources')
    const mac = join(root, 'platforms/macos')
    assert.deepEqual(hostSources(root), [join(import.meta.dirname, '../templates/base/platforms/macos/main.mm')])
    mkdirSync(mac, { recursive: true })
    for (const name of ['main.mm', 'MyModule.mm', 'MyModule.h', 'engine.cpp', 'icon.png']) writeFileSync(join(mac, name), '')
    assert.deepEqual(
        hostSources(root).sort(),
        ['main.mm', 'MyModule.mm', 'engine.cpp'].map((name) => join(mac, name)).sort(),
    )
})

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
    assert.equal(walk(args, direct).next, 'signing')
    const signed = { ...direct, signing: 'keychain', 'developer-id': 'Studio' }
    assert.equal(walk(args, signed).next, 'notarize')
    const skip = walk(args, { ...signed, notarize: 'skip' })
    assert.equal(skip.next, null)
    assert.ok(!buildTarget(skip.all).args.includes('--notary-profile'))
    const profile = { ...signed, notarize: 'profile' }
    assert.equal(walk(args, profile).next, 'notary-profile')
    assert.ok(buildTarget(walk(args, { ...profile, 'notary-profile': 'release' }).all).args.includes('--notary-profile'))
})

test('Apple credentials list shared and platform-specific certificates once per team', () => {
    const team = 'TEAM123456'
    const certificates = [
        { kind: 'distribution', name: 'Apple Distribution: Studio (TEAM123456)' },
        { kind: 'distribution', name: 'iPhone Distribution: Studio (TEAM123456)' },
        { kind: 'development', name: 'Apple Development: Jo (TEAM123456)' },
        { kind: 'mac-application', name: 'Mac App Distribution: Studio (TEAM123456)' },
        { kind: 'mac-installer', name: 'Mac Installer Distribution: Studio (TEAM123456)' },
        { kind: 'developer-id', name: 'Developer ID Application: Studio (TEAM123456)' },
    ].map((item) => ({ ...item, team }))
    const groups = certificateTeams(certificates)
    assert.equal(groups.length, 1)
    assert.deepEqual(groups[0].certificates.map(certificatePlatforms), [
        'iOS, macOS', 'iOS', 'iOS', 'macOS', 'macOS', 'macOS',
    ])
    assert.equal(certificatePlatforms({ kind: 'distribution' }), 'iOS')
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
    assert.equal(walk(args, store).next, 'signing')
    const keychain = { ...store, signing: 'keychain' }
    assert.deepEqual(optionsOf(args.team, keychain).map((item) => item.value), ['TEAM123456'])
    assert.equal(resolve('macos', 'app-store').signing, 'keychain')
    assert.throws(() => resolve('macos', 'app-store', '--signing', 'managed'), { code: 'missing_credentials' })
    assert.throws(() => resolve('macos', 'app-store', '--signing', 'unsigned'), { code: 'invalid_arg' })
    assert.deepEqual(optionsOf(args['developer-id'], { signing: 'keychain' }).map((item) => item.value), ['C'.repeat(40)])
    assert.equal(resolve('macos', 'app-store').team, 'TEAM123456')
    assert.throws(() => resolve('macos', 'app-store', '--team', 'TEAM654321'), { code: 'invalid_arg' })
    const selected = walk(args, keychain).all
    assert.equal(selected.team, 'TEAM123456')
    assert.equal(walk(args, selected).next, 'app-id')
    await assert.rejects(buildApp(dir, {}, { store_team: optionsOf(args.team, keychain)[0] }, dir), { code: 'no_app_id' })
    await args['app-id'].confirm.run('com.example.game', selected)
    assert.deepEqual(execute.mock.calls[0].arguments[0], ['app-id', '--set', 'com.example.game', '--team', 'TEAM123456', '--dir', dir])
    const target = buildTarget(walk(args, { ...selected, 'app-id': 'com.example.game' }).all)
    assert.equal(target.type, 'Mac App Store')
    assert.equal(target.store, undefined)
    assert.ok(target.args.includes('TEAM123456'))
    assert.ok(target.args.includes('keychain'))
    assert.deepEqual(target.before, [])
    assert.ok(!target.args.includes('--app-id'))
    const installer = {
        kind: 'mac-installer', team: 'TEAM654321', id: 'stored',
        name: '3rd Party Mac Developer Installer: Other (TEAM654321)',
        sha1: 'E'.repeat(40), expires: new Date(Date.now() + 864e5),
    }
    const managed = storePairs([installer]).get(installer.team)
    assert.equal(managed.application, undefined)
    assert.equal(managed.installer.id, 'stored')
    assert.equal(storePairs().get(installer.team).installer, undefined)
    assert.equal(storePairs([{ ...installer, status: 'revoked' }]).size, 0)
    assert.equal(storePairs([{ ...installer, expires: new Date(0) }]).size, 0)
    writeFileSync(security, '#!/bin/sh\nexit 0\n')
    assert.throws(() => resolve('macos', 'app-store', '--signing', 'keychain'), { code: 'missing_credentials' })
    assert.throws(() => resolve('macos', 'app-store'), { code: 'missing_credentials' })
})

test('only the Mac App Store can prepare an installer and Developer ID uses the portal', () => {
    const { kind } = createCertificateArgs([{ value: 'key' }])
    assert.deepEqual(optionsOf(kind, {}).map((item) => item.value), ['distribution', 'development', 'mac-installer', 'developer-id'])
    const credentials = (...argv) => resolveArgs(CREDENTIALS, parseFlags(CREDENTIALS, { argv, command: 'credentials' }))
    assert.throws(() => credentials('macos', 'certificate', 'ensure'), { code: 'no_api_key' })
    assert.equal(credentials('macos', 'certificate', 'create', 'developer-id', '--team', 'TEAM123456').cer, '')
    for (const flags of [
        ['ios', 'certificate', 'create', 'developer-id'],
        ['ios', 'certificate', 'ensure'],
        ['macos', 'api-key', 'ensure'],
        ['macos', 'profile', 'list'],
        ['ios', 'certificate', 'create', 'mac-installer'],
        ['macos', 'certificate', 'create', 'development'],
    ]) assert.throws(() => credentials(...flags), { code: 'invalid_arg' })
})

test('macOS history reveals the distribution artifact and only runs local and direct builds', () => {
    const build = { platform: 'macos', status: 'built', app: 'Game.app', zip: 'Game.zip' }
    assert.equal(builtFile(historyBuild(build)), build.app)
    assert.equal(builtFile(historyBuild({ ...build, signing: 'developer-id' })), build.zip)
    const local = { platform: 'macos', status: 'built', signing: 'ad-hoc', app: join(home, 'Game.app') }
    assert.equal(builtFile(historyBuild(local)), local.app)
    assert.equal(builtFile(historyBuild({ ...local, dmg: 'Game.dmg' })), 'Game.dmg')
    mkdirSync(local.app)
    assert.equal(installTarget(local).file, local.app)
    const direct = { ...local, signing: 'developer-id', dmg: 'Game.dmg' }
    assert.equal(builtFile(historyBuild(direct)), direct.dmg)
    const store = { ...build, distribution: 'app-store', pkg: 'Game.pkg' }
    assert.equal(builtFile(historyBuild(store)), store.pkg)
    assert.match(installTarget(store).reason, /local build/)
})

test('Mac App Store imports a team key, resumes certificate creation and reuses the pair', { skip: process.platform === 'win32' }, async (t) => {
    const path = process.env.PATH
    process.env.PATH = `${home}:${path}`
    t.after(() => { process.env.PATH = path })
    writeFileSync(join(home, 'security'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const key = join(home, 'AuthKey_ABCDEF1234.p8')
    const issuer = randomUUID()
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    writeFileSync(key, privateKey.export({ type: 'pkcs8', format: 'pem' }))
    const run = (args, env = {}) => {
        const result = spawnSync(process.execPath, [join(import.meta.dirname, '../bin/uno.js'), ...args], {
            cwd: home, encoding: 'utf8',
            env: {
                ...process.env, FAKE_APPLE: '1', FAKE_APPLE_STATE: join(home, 'apple.json'),
                NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-apple.mjs')}`, ...env,
            },
        })
        const last = JSON.parse(result.stdout.trim().split('\n').at(-1))
        if (env.FAKE_INSTALLER_STATUS) return last
        assert.equal(result.status, 0, last.message ?? result.stderr)
        return last.data
    }
    const { args, buildTarget } = createBuildWorkflow(home, run)
    const store = { platform: 'macos', distribution: 'app-store' }
    assert.deepEqual(optionsOf(args.signing, store).map((item) => item.label), ['Create Mac App Store certificates', 'Keychain'])
    const selection = { ...store, signing: 'import' }
    assert.equal(walk(args, selection).next, 'file')
    const { next, all } = walk(args, { ...selection, file: key })
    assert.equal(next, 'mac-issuer-id')
    assert.equal(all['key-id'], 'ABCDEF1234')
    await args[next].confirm.run(issuer, all)
    const target = buildTarget(walk(args, { ...all, [next]: issuer }).all)
    assert.equal(target.before.length, 1)
    assert.ok(!target.args.includes(key))
    assert.ok(target.args.includes('ABCDE12345'))
    const [prepare] = target.before
    assert.deepEqual(prepare, ['credentials', '--platform', 'macos', '--type', 'certificate', '--action', 'ensure', '--issuer-id', issuer])
    assert.equal(run(prepare, { FAKE_INSTALLER_STATUS: '409' }).code, 'certificate_limit')
    const ios = run(['credentials', 'ios', 'certificate', 'list'])
    assert.deepEqual(ios.certificates.map((item) => item.kind), ['distribution'])
    const [retry] = optionsOf(args.signing, store)
    assert.equal(retry.value, 'create')
    const pending = walk(args, { ...store, signing: retry.value }).all
    assert.deepEqual(buildTarget(pending).before, [prepare])
    assert.ok(buildTarget(pending).args.includes('managed'))
    // A matching installer in Keychain must not satisfy a request for managed credentials.
    writeFileSync(join(home, 'security'), `#!/bin/sh
echo '1) ${'E'.repeat(40)} "Apple Distribution: Other (ABCDE12345)"'
if [ "$#" = 2 ]; then echo '2) ${'F'.repeat(40)} "3rd Party Mac Developer Installer: ABCDE12345"'; fi
`)
    const ready = run(prepare)
    assert.deepEqual(ready.created.map((item) => item.kind), ['mac-installer'])
    assert.equal(ready.team, 'ABCDE12345')
    assert.ok(!('password' in ready.created[0]))
    assert.deepEqual(run(prepare).created, [])
    assert.deepEqual(optionsOf(args.signing, store).map((item) => item.label), ['uno credentials', 'Keychain'])
    assert.equal(args.signing.warning(store), undefined)
    const managed = { ...store, signing: 'managed' }
    const [team] = optionsOf(args.team, managed)
    assert.equal(team.value, 'ABCDE12345')
    assert.equal(team.application.id, ios.certificates[0].id)
    assert.equal(team.installer.id, ready.created[0].id)
    const built = buildTarget(walk(args, managed).all)
    assert.deepEqual(built.before, [])
    assert.ok(built.args.includes('managed'))
    assert.ok(built.args.includes(team.value))
    assert.equal(resolve('macos', 'app-store').signing, 'managed')
    const keychain = { ...store, signing: 'keychain' }
    const [external] = optionsOf(args.team, keychain)
    assert.equal(external.application.hash, 'E'.repeat(40))
    assert.equal(external.installer.hash, 'F'.repeat(40))
    assert.equal(resolve('macos', 'app-store', '--signing', 'keychain').team, team.value)
    writeFileSync(join(home, 'security'), '#!/bin/sh\nexit 0\n')
    assert.throws(() => resolve('macos', 'app-store', '--signing', 'keychain'), { code: 'missing_credentials' })
    assert.equal(resolve('macos', 'app-store').team, team.value)
    const items = run(['credentials', 'macos', 'certificate', 'list']).certificates
    assert.equal(items.length, 2)
    assert.ok(items.every((item) => item.status === 'active'))
    const apple = ['credentials', 'apple', 'certificate']
    assert.deepEqual(run([...apple, 'list']).certificates, items)
    run([...apple, 'create', 'development'])
    const kinds = (platform) => run(['credentials', platform, 'certificate', 'list']).certificates
        .map((item) => item.kind).sort()
    assert.deepEqual(kinds('apple'), ['development', 'distribution', 'mac-installer'])
    assert.deepEqual(kinds('ios'), ['development', 'distribution'])
    assert.deepEqual(kinds('macos'), ['distribution', 'mac-installer'])
    const exported = run([...apple, 'export', '--id', team.installer.id, '--dir', home])
    run([...apple, 'remove', '--id', team.installer.id])
    assert.equal(run([...apple, 'import', '--file', exported.file]).sha1, team.installer.hash)
    const state = join(home, 'apple.json')
    const active = JSON.parse(readFileSync(state, 'utf8')).filter((item) => item.id !== ready.created[0].appleId)
    writeFileSync(state, JSON.stringify(active))
    assert.deepEqual(run(prepare).created.map((item) => item.kind), ['mac-installer'])
})
