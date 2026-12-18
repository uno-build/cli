// The app id of a project: the provisional one of uno create, uno app-id, which says it and sets another one after
// Apple says it is free, and what registers it, which fails with no_app_id while it is the provisional one. Run
// as commands with a home of their own, and with the Apple of fake-apple.mjs.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isProvisional, projectAppIds, provisionalAppId, writeAppId } from '../lib/app-id.js'

const UNO = join(import.meta.dirname, '..', 'bin', 'uno.js')
const TEMPLATE = join(import.meta.dirname, '..', 'templates', 'base', 'platforms')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uno-app-id-')))
after(() => rmSync(dir, { recursive: true, force: true }))

const ID = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f'
const TEAM = 'ABCDE12345'
const FAKE_APPLE = { FAKE_APPLE: '1', NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-apple.mjs')}` }

// A project with the platforms of the template, of the app id given.
function project(name, appId = 'uno.build.game') {
    const root = join(dir, name)
    mkdirSync(root, { recursive: true })
    cpSync(TEMPLATE, join(root, 'platforms'), { recursive: true })
    writeFileSync(join(root, 'uno.config.json'), JSON.stringify({ id: ID, title: 'Game' }))
    for (const file of ['platforms/ios/App.xcodeproj/project.pbxproj', 'platforms/android/app/build.gradle']) {
        const path = join(root, file)
        writeFileSync(path, readFileSync(path, 'utf8').replaceAll('{{app-id}}', appId))
    }
    return root
}

// A home with the records given in its credentials.json, an Apple Distribution certificate, without its .p12, and the
// .p8 of a team key.
function home(name, { key = false, certificate = false, profiles = [] } = {}) {
    const own = join(dir, name)
    const records = profiles.map((profile) => ({
        id: randomUUID(),
        type: 'apple.profile',
        platform: 'ios',
        project: ID,
        blob: 'none',
        ...profile,
    }))
    if (certificate) {
        records.push({
            id: randomUUID(),
            type: 'apple.certificate',
            project: null,
            blob: 'none',
            kind: 'distribution',
            name: `Apple Distribution: Game (${TEAM})`,
            team: TEAM,
            expires: new Date(Date.now() + 864e5).toISOString(),
        })
    }
    if (key) {
        const pem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' })
        const blob = createHash('sha256').update(pem).digest('hex')
        mkdirSync(join(own, '.uno/credentials'), { recursive: true, mode: 0o700 })
        writeFileSync(join(own, '.uno/credentials', blob), pem, { mode: 0o600 })
        records.push({ id: randomUUID(), type: 'apple.api-key', project: null, blob, keyId: 'KEYONE0000', issuerId: randomUUID(), team: TEAM })
    }
    mkdirSync(join(own, '.uno'), { recursive: true })
    writeFileSync(join(own, '.uno/credentials.json'), JSON.stringify(records))
    return own
}

function uno(args, { cwd, own = home(`home-${randomUUID()}`), env = {} }) {
    const result = spawnSync(process.execPath, [UNO, ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, HOME: own, ...FAKE_APPLE, ...env },
    })
    const events = result.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    const last = events.at(-1)
    return { code: result.status, events, data: last.type === 'result' ? last.data : last }
}

describe('the app id', () => {
    test('the provisional one is of the title, and starts with a letter', () => {
        assert.equal(provisionalAppId('Space Race'), 'uno.build.spacerace')
        assert.equal(provisionalAppId('2048'), 'uno.build.app2048')
        assert.ok(isProvisional('uno.build.game'))
        assert.equal(isProvisional('com.uno.build.game'), false)
        assert.equal(isProvisional(undefined), false)
    })

    test('is written into both platforms, leaving the settings that refer to another', () => {
        const root = project('written')
        const pbxproj = join(root, 'platforms/ios/App.xcodeproj/project.pbxproj')
        writeFileSync(pbxproj, `${readFileSync(pbxproj, 'utf8')}\nPRODUCT_BUNDLE_IDENTIFIER = "$(BASE).tests";\n`)
        assert.deepEqual(writeAppId(root, 'com.example.game'), ['ios', 'android'])
        assert.deepEqual(projectAppIds(root), { ios: 'com.example.game', android: 'com.example.game' })
        assert.match(readFileSync(pbxproj, 'utf8'), /\$\(BASE\)\.tests/)
    })

    test('uno app-id shows manual changes and provisional status per platform', () => {
        const cwd = project('different')
        const file = join(cwd, 'platforms/ios/App.xcodeproj/project.pbxproj')
        writeFileSync(file, readFileSync(file, 'utf8').replaceAll('uno.build.game', 'com.example.game'))
        const result = spawnSync(process.execPath, [UNO, 'app-id'], {
            cwd, encoding: 'utf8', env: { ...process.env, UNO_OUTPUT: 'human', NO_COLOR: '1' },
        })
        assert.equal(result.status, 0, result.stderr)
        assert.equal(result.stdout, 'iOS bundle ID           com.example.game\nAndroid application ID  uno.build.game  (provisional)\n')
    })

    test('uno app-id says it, and --set takes only a real one', () => {
        const root = project('said')
        assert.deepEqual(uno(['app-id'], { cwd: root }).data, {
            appId: 'uno.build.game',
            ios: 'uno.build.game',
            android: 'uno.build.game',
            provisional: true,
        })
        for (const id of ['uno.build.other', 'com.my-company.game', 'game']) {
            const { code, data } = uno(['app-id', '--set', id], { cwd: root })
            assert.equal(code, 2)
            assert.equal(data.code, 'invalid_arg')
        }
        assert.equal(uno(['app-id'], { cwd: dir }).data.code, 'no_project')
    })

    test('--set without a team key writes it without asking Apple, and warns of the profiles it leaves', () => {
        const root = project('unregistered')
        const own = home('home-profiles', { profiles: [{ distribution: 'app-store', appId: 'com.old.game' }] })
        const log = join(dir, 'unregistered.log')
        const { code, events, data } = uno(['app-id', '--set', 'com.example.game'], {
            cwd: root,
            own,
            env: { FAKE_APPLE_LOG: log },
        })
        assert.equal(code, 0, JSON.stringify(data))
        assert.deepEqual(data, { appId: 'com.example.game', previous: 'uno.build.game', platforms: ['ios', 'android'], apple: null })
        assert.equal(existsSync(log), false)
        assert.ok(events.some((event) => event.type === 'warn' && /app-store/.test(event.text)))
        assert.equal(uno(['app-id'], { cwd: root }).data.provisional, false)
    })

    test('--set registers it in the team of the only key, and writes nothing when another team has it', () => {
        const root = project('registered')
        const own = home('home-key', { key: true })
        const taken = uno(['app-id', '--set', 'com.taken.game'], {
            cwd: root,
            own,
            env: { FAKE_APPLE_NO_BUNDLES: '1', FAKE_APPLE_BUNDLE_TAKEN: '1' },
        })
        assert.equal(taken.code, 1)
        assert.equal(taken.data.code, 'bundle_id_taken')
        assert.equal(projectAppIds(root).ios, 'uno.build.game')

        const set = uno(['app-id', '--set', 'com.example.game'], { cwd: root, own, env: { FAKE_APPLE_NO_BUNDLES: '1' } })
        assert.equal(set.code, 0, JSON.stringify(set.data))
        assert.deepEqual(set.data.apple, { team: TEAM, registered: true })
        // Of a team that uno keeps no key of, it is not registered.
        const other = uno(['app-id', '--set', 'com.example.other', '--team', 'ZZZZZ99999'], { cwd: root, own })
        assert.equal(other.data.apple, null)
    })

    test('the stores fail with no_app_id while it is the provisional one', () => {
        const root = project('stores')
        for (const args of [
            ['submit', '--platform', 'android', '--action', 'list'],
            ['submit', '--platform', 'ios', '--action', 'list'],
        ]) {
            const { code, data } = uno(args, { cwd: root })
            assert.equal(code, 1)
            assert.equal(data.code, 'no_app_id')
            assert.equal(data.appId, 'uno.build.game')
        }
    })

    test(
        'a signed device build and a provisioning profile fail with no_app_id while it is the provisional one',
        { skip: process.platform !== 'darwin' },
        () => {
            const root = project('signed')
            writeFileSync(join(root, 'uno.config.json'), JSON.stringify({ id: ID, title: 'Game', dist: 'dist/' }))
            const own = home('home-signed', { key: true, certificate: true })
            // So that the profile finds the project by its id.
            writeFileSync(join(own, '.uno/projects.json'), JSON.stringify([{ id: ID, path: root, title: 'Game' }]))
            const build = spawnSync(
                process.execPath,
                [join(import.meta.dirname, '../commands/build/ios/build.mjs'), '--target', 'device', '--team', TEAM],
                { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: own } },
            )
            assert.equal(JSON.parse(build.stdout.trim().split('\n').at(-1)).code, 'no_app_id')
            const profile = uno(
                ['credentials', '--platform', 'ios', '--type', 'profile', '--action', 'create', '--distribution', 'app-store', '--project', ID],
                { cwd: root, own },
            )
            assert.equal(profile.data.code, 'no_app_id')
        },
    )
})
