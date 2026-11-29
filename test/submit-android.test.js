// uno submit --action list of Android, run as a command with a home of its own and the Google of fake-google.mjs: the
// releases of the app in each track of Google Play, with a key of a Google service account that uno keeps.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const UNO = join(import.meta.dirname, '..', 'bin', 'uno.js')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uno-submit-android-')))
after(() => rmSync(dir, { recursive: true, force: true }))

const home = join(dir, 'home')
const log = join(dir, 'google.log')

function submit(args, env = {}) {
    const result = spawnSync(process.execPath, [UNO, 'submit', '--platform', 'android', ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: {
            ...process.env,
            HOME: home,
            FAKE_GOOGLE: '1',
            FAKE_GOOGLE_LOG: log,
            NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-google.mjs')}`,
            ...env,
        },
    })
    const events = result.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line))
    const last = events.at(-1)
    return { code: result.status, events, data: last.type === 'result' ? last.data : last }
}

// A key of a service account, kept as uno credentials keeps it: its .json, by its SHA-256, and its record.
function keepKey(email) {
    const json = JSON.stringify({
        type: 'service_account',
        project_id: 'my-game-123',
        private_key_id: '0123456789abcdef0123456789abcdef01234567',
        private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
        client_email: email,
    })
    const blob = createHash('sha256').update(json).digest('hex')
    mkdirSync(join(home, '.uno/credentials'), { recursive: true })
    writeFileSync(join(home, '.uno/credentials', blob), json)
    const index = join(home, '.uno/credentials.json')
    let records = []
    try {
        records = JSON.parse(readFileSync(index, 'utf8'))
    } catch {}
    const record = { id: randomUUID(), type: 'google.service-account-key', project: null, blob, email, projectId: 'my-game-123', keyId: '0123456789abcdef0123456789abcdef01234567', created: new Date().toISOString() }
    writeFileSync(index, JSON.stringify([...records, record]))
}

describe('uno submit --action list of Android', () => {
    test('lists the releases of the app in each track, the newest first, and the version codes uploaded', () => {
        const list = (args = [], env) => submit(['--action', 'list', '--package', 'com.example.game', ...args], env)
        // Android only lists, for now: --action is required, and upload is not one of its options.
        assert.equal(submit([]).data.arg, 'action')
        assert.deepEqual(submit([]).data.options.map((option) => option.value), ['list'])
        assert.equal(submit(['--action', 'upload']).data.code, 'invalid_arg')
        // Out of a project, the package name is asked.
        assert.equal(submit(['--action', 'list']).data.arg, 'package')
        assert.equal(list().data.code, 'no_service_account_key')

        keepKey('uno-play@my-game-123.iam.gserviceaccount.com')
        assert.equal(list(['--service-account', 'other@x.iam.gserviceaccount.com']).data.arg, 'service-account')
        assert.equal(submit(['--action', 'list', '--package', 'com.example.other']).data.code, 'app_missing')
        assert.equal(list([], { FAKE_GOOGLE_NO_PERMISSION: '1' }).data.code, 'no_permission')
        const disabled = list([], { FAKE_GOOGLE_API_DISABLED: '1' })
        assert.equal(disabled.data.code, 'api_disabled')
        assert.match(disabled.data.hint, /androidpublisher\.googleapis\.com\?project=my-game-123/)
        assert.equal(list([], { FAKE_GOOGLE_REJECT: '1' }).data.code, 'key_rejected')
        assert.deepEqual(list([], { FAKE_GOOGLE_NO_RELEASES: '1' }).data.releases, [])

        rmSync(log, { force: true })
        const listed = list()
        assert.equal(listed.code, 0, JSON.stringify(listed.data))
        assert.deepEqual(listed.data.app, { packageName: 'com.example.game' })
        assert.equal(listed.data.serviceAccount, 'uno-play@my-game-123.iam.gserviceaccount.com')
        assert.deepEqual(
            listed.data.releases.map(({ track, versionCodes, status, userFraction }) => [track, versionCodes.join(), status, userFraction]),
            [
                ['internal', '7', 'completed', null],
                ['alpha', '6', 'inProgress', 0.2],
                ['internal', '6', 'draft', null],
                ['production', '5', 'completed', null],
            ],
        )
        assert.deepEqual(listed.data.versionCodes, ['8', '7', '6', '5'])
        // The edit it reads is deleted, never committed.
        assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
            'POST /com.example.game/edits',
            'GET /com.example.game/edits/EDIT1/tracks',
            'GET /com.example.game/edits/EDIT1/bundles',
            'DELETE /com.example.game/edits/EDIT1',
        ])

        // A key whose service account does not see the app is passed over for the next one.
        keepKey('second@my-game-123.iam.gserviceaccount.com')
        const invited = { FAKE_GOOGLE_INVITED: 'second@my-game-123.iam.gserviceaccount.com' }
        assert.equal(list([], invited).data.serviceAccount, 'second@my-game-123.iam.gserviceaccount.com')
        const none = list([], { FAKE_GOOGLE_INVITED: 'nobody@x.iam.gserviceaccount.com' })
        assert.equal(none.data.code, 'no_permission')
        assert.match(none.data.message, /^No service account of the keys/)
    })

    test('the package name is the applicationId of the Android project of the folder', () => {
        const root = join(dir, 'game')
        mkdirSync(join(root, 'platforms/android/app'), { recursive: true })
        writeFileSync(
            join(root, 'platforms/android/app/build.gradle'),
            "android {\n    defaultConfig {\n        applicationId = 'com.example.game'\n    }\n}\n",
        )
        const listed = spawnSync(process.execPath, [UNO, 'submit', '--platform', 'android', '--action', 'list'], {
            cwd: root,
            encoding: 'utf8',
            env: { ...process.env, HOME: home, FAKE_GOOGLE: '1', NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-google.mjs')}` },
        })
        const last = JSON.parse(listed.stdout.trim().split('\n').at(-1))
        assert.equal(last.type, 'result', listed.stdout)
        assert.equal(last.data.app.packageName, 'com.example.game')
    })
})
