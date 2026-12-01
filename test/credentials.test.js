// uno credentials, run as a command with a home of its own, so that it never writes the credentials of the user: the
// upload key of a project, made and imported with keytool when the JDK is there, listed and removed.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const UNO = join(import.meta.dirname, '..', 'bin', 'uno.js')
// Real, as the commands see their folder: /var of macOS is /private/var.
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uno-credentials-')))
const home = join(dir, 'home')
after(() => rmSync(dir, { recursive: true, force: true }))

const hasKeytool = spawnSync('keytool', ['-help']).status === 0
const ID = '0b6e2a1c-5f4d-4c3b-9a8e-7d6c5b4a3f21'
// The folder of the files of the credentials, and the list of what they are next to it, or none.
const CREDENTIALS = join(home, '.uno/credentials')
const INDEX = join(home, '.uno/credentials.json')
const kept = () => (existsSync(INDEX) ? JSON.parse(readFileSync(INDEX, 'utf8')) : [])

// Runs uno in the folder given, with the home of the tests and the environment given; returns its exit code and the
// data of its result, or its error.
function uno(args, { cwd = dir, env = {} } = {}) {
    const result = spawnSync(process.execPath, [UNO, 'credentials', ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, HOME: home, ...env },
    })
    const events = result.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    const last = events.at(-1)
    return { code: result.status, events, data: last.type === 'result' ? last.data : last }
}

const keystore = (...flags) => ['--platform', 'android', '--type', 'keystore', ...flags]

function project(name, config) {
    const root = join(dir, name)
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'uno.config.json'), JSON.stringify(config))
    return root
}

describe('uno credentials', () => {
    test('says which platform, type and action it takes', () => {
        const { code, data } = uno([])
        assert.equal(code, 2)
        assert.equal(data.code, 'missing_arg')
        assert.equal(data.arg, 'platform')
        assert.equal(uno(['--platform', 'android', '--type', 'keystore']).data.arg, 'action')
    })

    test('a project without an id has no credentials', () => {
        const root = project('no-id', { title: 'Old' })
        const { code, data } = uno(keystore('--action', 'create'), { cwd: root })
        assert.equal(code, 1)
        assert.equal(data.code, 'no_project_id')
        assert.equal(uno(keystore('--action', 'create')).data.code, 'no_project')
    })

    test('remove takes the id of the keystore, always given', () => {
        const root = project('remove', { id: ID })
        const { code, data } = uno(keystore('--action', 'remove'), { cwd: root })
        assert.equal(code, 2)
        assert.equal(data.arg, 'id')
        assert.equal(uno(keystore('--action', 'remove', '--id', 'upload.jks')).data.arg, 'id')
        assert.equal(uno(keystore('--action', 'remove', '--id', ID)).data.code, 'not_found')
        assert.equal(uno(keystore('--action', 'remove', '--id', ID, '--project', ID)).data.code, 'arg_not_applicable')
    })

    test(
        'create makes the upload key of the project once, private, and list and remove find it',
        { skip: !hasKeytool },
        () => {
            const root = project('game', { id: ID, title: 'My, Game' })
            const created = uno(keystore('--action', 'create'), { cwd: root })
            assert.equal(created.code, 0, JSON.stringify(created.data))
            assert.equal(created.data.type, 'android.keystore')
            assert.equal(created.data.project, ID)
            assert.equal(created.data.title, 'My, Game')
            assert.equal(created.data.alias, undefined)
            assert.equal(created.data.password, undefined)
            assert.match(created.data.sha256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
            assert.ok(created.events.some((event) => event.type === 'warn'))
            // Its file is named by its SHA-256, and private, as their folder is, alone in it, and the list next to it.
            const blob = join(CREDENTIALS, created.data.blob)
            assert.match(created.data.blob, /^[0-9a-f]{64}$/)
            assert.equal(createHash('sha256').update(readFileSync(blob)).digest('hex'), created.data.blob)
            for (const file of [blob, INDEX]) {
                assert.equal(statSync(file).mode & 0o777, 0o600, file)
            }
            assert.equal(statSync(CREDENTIALS).mode & 0o777, 0o700)
            assert.deepEqual(readdirSync(CREDENTIALS), [created.data.blob])
            assert.ok(!existsSync(join(home, '.uno/credentials.lock')))
            const [record] = kept()
            assert.deepEqual(Object.keys(record), ['id', 'type', 'project', 'blob', 'sha1', 'sha256', 'password', 'expires', 'created'])
            assert.equal(record.id, created.data.id)
            assert.equal(record.sha256, created.data.sha256)

            assert.equal(
                uno(keystore('--action', 'create'), { cwd: root }).data.code,
                'credentials_exist',
            )

            const listed = uno(keystore('--action', 'list'), { cwd: root }).data.keystores
            assert.deepEqual(
                listed.map(({ id, project, title, paths }) => ({ id, project, title, paths })),
                [{ id: created.data.id, project: ID, title: 'My, Game', paths: [root] }],
            )
            assert.equal(uno(keystore('--action', 'list')).data.keystores.length, 1)

            // export writes a copy named by the project, with its password next to it, private, which import takes
            // back as it is; it never writes over one, and takes a folder that is there, always given.
            const out = join(dir, 'exported')
            mkdirSync(out)
            assert.equal(uno(keystore('--action', 'export', '--id', created.data.id)).data.arg, 'dir')
            assert.equal(uno(keystore('--action', 'export', '--id', created.data.id, '--dir', join(dir, 'nowhere'))).data.arg, 'dir')
            const exported = uno(keystore('--action', 'export', '--id', created.data.id, '--dir', out))
            assert.equal(exported.code, 0, JSON.stringify(exported.data))
            assert.equal(exported.data.file, join(out, 'my-game.jks'))
            assert.equal(exported.data.passwordFile, join(out, 'my-game.password'))
            assert.equal(exported.data.password, undefined)
            assert.deepEqual(readFileSync(exported.data.file), readFileSync(blob))
            assert.equal(readFileSync(exported.data.passwordFile, 'utf8'), `${record.password}\n`)
            for (const file of [exported.data.file, exported.data.passwordFile]) {
                assert.equal(statSync(file).mode & 0o777, 0o600, file)
            }
            assert.equal(uno(keystore('--action', 'export', '--id', created.data.id, '--dir', out)).data.code, 'file_exists')
            const OTHER = '9d1f3a7e-2b4c-4e6d-8f0a-1c2b3d4e5f60'
            const back = uno(keystore('--action', 'import', '--file', exported.data.file, '--project', OTHER), {
                env: { UNO_KEYSTORE_PASSWORD: undefined },
            })
            assert.equal(back.code, 0, JSON.stringify(back.data))
            assert.equal(back.data.sha256, created.data.sha256)
            uno(keystore('--action', 'remove', '--id', back.data.id))

            const removed = uno(keystore('--action', 'remove', '--id', created.data.id))
            assert.equal(removed.code, 0)
            assert.ok(!existsSync(blob))
            assert.deepEqual(kept(), [])
            assert.deepEqual(uno(keystore('--action', 'list', '--all')).data.keystores, [])
        },
    )

    test(
        'import takes a keystore kept by uno without its password, which uno keeps',
        { skip: !hasKeytool },
        () => {
            const OTHER = '9d1f3a7e-2b4c-4e6d-8f0a-1c2b3d4e5f60'
            const root = project('made', { id: ID, title: 'Made' })
            const made = uno(keystore('--action', 'create'), { cwd: root })
            assert.equal(made.code, 0, JSON.stringify(made.data))
            const imported = uno(
                keystore('--action', 'import', '--file', join(CREDENTIALS, made.data.blob), '--project', OTHER),
                { env: { UNO_KEYSTORE_PASSWORD: undefined } },
            )
            assert.equal(imported.code, 0, JSON.stringify(imported.data))
            assert.equal(imported.data.project, OTHER)
            assert.equal(imported.data.sha256, made.data.sha256)
            uno(keystore('--action', 'remove', '--id', made.data.id))
            uno(keystore('--action', 'remove', '--id', imported.data.id))
            assert.deepEqual(kept(), [])
        },
    )

    test(
        'import takes the only key of a keystore with its passwords, as upload, and keeps its certificate',
        { skip: !hasKeytool },
        () => {
            const root = project('imported', { id: ID, title: 'Imported' })
            const generate = (file, alias) =>
                spawnSync('keytool', [
                    '-genkeypair',
                    '-keystore',
                    file,
                    '-storetype',
                    'JKS',
                    '-alias',
                    alias,
                    '-keyalg',
                    'RSA',
                    '-keysize',
                    '2048',
                    '-validity',
                    '100',
                    '-dname',
                    `CN=${alias}`,
                    '-storepass',
                    'store123',
                    '-keypass',
                    'key12345',
                ])
            const source = join(dir, 'mine.jks')
            const several = join(dir, 'several.jks')
            generate(source, 'mine')
            for (const alias of ['one', 'two']) generate(several, alias)
            const run = (env, file = source) =>
                uno(keystore('--action', 'import', '--file', file), { cwd: root, env })

            assert.equal(
                run({ UNO_KEYSTORE_PASSWORD: 'wrong123' }).data.code,
                'invalid_credentials',
            )
            const of_several = run({ UNO_KEYSTORE_PASSWORD: 'store123' }, several)
            assert.equal(of_several.code, 2)
            assert.equal(of_several.data.arg, 'file')
            assert.equal(
                run({ UNO_KEYSTORE_PASSWORD: 'store123' }).data.code,
                'invalid_credentials',
            )
            assert.deepEqual(kept(), [])

            const imported = run({
                UNO_KEYSTORE_PASSWORD: 'store123',
                UNO_KEY_PASSWORD: 'key12345',
            })
            assert.equal(imported.code, 0, JSON.stringify(imported.data))
            assert.equal(imported.data.alias, undefined)
            const list = (file) =>
                spawnSync('keytool', ['-list', '-v', '-keystore', file, '-storepass', 'store123'], {
                    encoding: 'utf8',
                    env: { ...process.env, JAVA_TOOL_OPTIONS: '-Duser.language=en' },
                }).stdout
            assert.ok(list(source).includes(imported.data.sha256))
            const listed = list(join(CREDENTIALS, imported.data.blob))
            assert.match(listed, /^Alias name: upload$/m)
            assert.ok(listed.includes(imported.data.sha256))
            assert.ok(!('alias' in kept()[0]))
            uno(keystore('--action', 'remove', '--id', imported.data.id))
        },
    )

    test('a Google service account key is imported once Google takes it, one for each service account, and exported and removed', () => {
        const FAKE_GOOGLE = { FAKE_GOOGLE: '1', NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-google.mjs')}` }
        const account = (fields = {}) => ({
            type: 'service_account',
            project_id: 'my-game-123',
            private_key_id: '0123456789abcdef0123456789abcdef01234567',
            private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
            client_email: 'uno-play@my-game-123.iam.gserviceaccount.com',
            client_id: '100000000000000000001',
            ...fields,
        })
        const write = (name, value) => {
            const file = join(dir, name)
            writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
            return file
        }
        const serviceAccount = (...flags) => ['--platform', 'android', '--type', 'service-account-key', ...flags]
        const importing = (file, env = {}) => uno(serviceAccount('--action', 'import', '--file', file), { env: { ...FAKE_GOOGLE, ...env } })

        assert.equal(importing(write('key.p8', '{}')).data.arg, 'file')
        assert.equal(importing(write('text.json', 'not json')).data.code, 'invalid_key')
        assert.equal(importing(write('other.json', { type: 'authorized_user' })).data.code, 'invalid_key')
        assert.equal(importing(write('ec.json', account({
            private_key: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
        }))).data.code, 'invalid_key')
        const file = write('my-game-123-0123456789ab.json', account())
        assert.equal(importing(file, { FAKE_GOOGLE_REJECT: '1' }).data.code, 'key_rejected')
        assert.equal(importing(file, { FAKE_GOOGLE_UNREACHABLE: '1' }).data.code, 'api_failed')
        assert.deepEqual(kept(), [])

        const imported = importing(file)
        assert.equal(imported.code, 0, JSON.stringify(imported.data))
        assert.equal(imported.data.type, 'google.service-account-key')
        assert.equal(imported.data.project, null)
        assert.equal(imported.data.email, 'uno-play@my-game-123.iam.gserviceaccount.com')
        assert.equal(imported.data.projectId, 'my-game-123')
        assert.equal(imported.data.keyId, '0123456789abcdef0123456789abcdef01234567')
        assert.equal(imported.data.clientId, '100000000000000000001')
        assert.equal(imported.data.private_key, undefined)
        assert.deepEqual(readFileSync(join(CREDENTIALS, imported.data.blob)), readFileSync(file))
        // Another key of the same service account fails until the one kept is removed.
        const again = write('again.json', account({ private_key_id: 'f'.repeat(40) }))
        assert.equal(importing(again).data.code, 'credentials_exist')
        assert.equal(uno(serviceAccount('--action', 'import', '--file', file, '--project', ID)).data.code, 'arg_not_applicable')
        assert.equal(uno(serviceAccount('--action', 'create')).data.arg, 'action')

        const listed = uno(serviceAccount('--action', 'list')).data.serviceAccountKeys
        assert.deepEqual(listed, [imported.data])

        const out = join(dir, 'exported-service-account')
        mkdirSync(out)
        const exported = uno(serviceAccount('--action', 'export', '--id', imported.data.id, '--dir', out))
        assert.equal(exported.code, 0, JSON.stringify(exported.data))
        assert.equal(exported.data.file, join(out, 'my-game-123-0123456789ab.json'))
        assert.equal(exported.data.passwordFile, null)
        assert.deepEqual(readFileSync(exported.data.file), readFileSync(file))

        assert.equal(uno(serviceAccount('--action', 'remove', '--id', imported.data.id)).code, 0)
        assert.equal(uno(serviceAccount('--action', 'remove', '--id', imported.data.id)).data.code, 'not_found')
        assert.ok(!existsSync(join(CREDENTIALS, imported.data.blob)))
        assert.deepEqual(uno(serviceAccount('--action', 'list')).data.serviceAccountKeys, [])
    })
})
