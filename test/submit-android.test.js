// uno submit of Android, run as a command with a home of its own and the Google of fake-google.mjs: an .aab uploaded to
// a track of Google Play, and the releases of the app in each track, with a key of a Google service account that uno
// keeps.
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

// A key of a service account, kept as uno credentials keeps it in a home: its .json, by its SHA-256, and its record.
function keepKey(email, home_dir = home) {
    const json = JSON.stringify({
        type: 'service_account',
        project_id: 'my-game-123',
        private_key_id: '0123456789abcdef0123456789abcdef01234567',
        private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
        client_email: email,
    })
    const blob = createHash('sha256').update(json).digest('hex')
    mkdirSync(join(home_dir, '.uno/credentials'), { recursive: true })
    writeFileSync(join(home_dir, '.uno/credentials', blob), json)
    const index = join(home_dir, '.uno/credentials.json')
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

describe('uno submit --action upload of Android', () => {
    const upload_home = join(dir, 'home-upload')
    const aab = join(dir, 'game.aab')
    const upload = (args = [], env = {}) =>
        submit(['--file', aab, '--package', 'com.example.game', ...args], { HOME: upload_home, ...env })
    const calls = () => readFileSync(log, 'utf8').trim().split('\n')

    test('uploads the .aab into an edit, makes it the release of the track and commits it', () => {
        writeFileSync(aab, 'versionCode=9')
        // Upload is the default, and the .aab and the package name are asked out of a project.
        assert.equal(submit([]).data.arg, 'file')
        assert.equal(submit(['--file', aab]).data.arg, 'package')
        assert.equal(submit(['--file', join(import.meta.dirname, 'fake-google.mjs')]).data.code, 'invalid_arg')
        assert.equal(upload(['--track', 'nightly']).data.code, 'invalid_arg')
        assert.equal(upload(['--wait']).data.code, 'arg_not_applicable')
        assert.equal(upload().data.code, 'no_service_account_key')

        keepKey('uno-play@my-game-123.iam.gserviceaccount.com', upload_home)
        rmSync(log, { force: true })
        const uploaded = upload()
        assert.equal(uploaded.code, 0, JSON.stringify(uploaded.data))
        const { message, ...rest } = uploaded.data
        assert.deepEqual(rest, {
            app: { packageName: 'com.example.game' },
            aab,
            versionCode: '9',
            track: 'internal',
            status: 'completed',
            rollout: null,
            sentForReview: true,
            serviceAccount: 'uno-play@my-game-123.iam.gserviceaccount.com',
        })
        assert.match(message, /internal testing: its testers get it in minutes/)
        assert.deepEqual(
            uploaded.events.filter((event) => event.type === 'step' && event.status === 'done').map((event) => event.title),
            ['Uploading game.aab to Google Play (0.0 MB)', 'Releasing 9 in internal testing'],
        )
        assert.deepEqual(calls(), [
            'POST /com.example.game/edits',
            'UPLOAD /com.example.game/edits/EDIT1/bundles',
            'PUT /com.example.game/edits/EDIT1/tracks/internal {"track":"internal","releases":[{"versionCodes":["9"],"status":"completed"}]}',
            'POST /com.example.game/edits/EDIT1:commit',
        ])

        // A staged rollout reaches the share of the users of --rollout, which it needs, and which nothing else takes.
        assert.equal(upload(['--track', 'production', '--status', 'inProgress']).data.arg, 'rollout')
        assert.equal(upload(['--rollout', '0.1']).data.code, 'arg_not_applicable')
        for (const bad of ['0', '1', '10%', 'x']) {
            assert.equal(upload(['--status', 'inProgress', '--rollout', bad]).data.code, 'invalid_arg', bad)
        }
        rmSync(log, { force: true })
        const staged = upload(['--track', 'production', '--status', 'inProgress', '--rollout', '0.1'])
        assert.equal(staged.code, 0, JSON.stringify(staged.data))
        assert.equal(staged.data.rollout, 0.1)
        assert.match(staged.data.message, /^It is rolling out to 10% of the users of production/)
        assert.equal(
            calls()[2],
            'PUT /com.example.game/edits/EDIT1/tracks/production {"track":"production","releases":[{"versionCodes":["9"],"status":"inProgress","userFraction":0.1}]}',
        )

        const draft = upload(['--track', 'production', '--status', 'draft'])
        assert.equal(draft.code, 0, JSON.stringify(draft.data))
        assert.equal(draft.data.track, 'production')
        assert.match(draft.data.message, /^It is a draft in production/)

        // An app that does not let the API send its changes for review has them committed, not sent.
        rmSync(log, { force: true })
        const not_sent = upload([], { FAKE_GOOGLE_NOT_SENT: '1' })
        assert.equal(not_sent.data.sentForReview, false, JSON.stringify(not_sent.data))
        assert.match(not_sent.data.message, /not sent for review/)
        assert.deepEqual(calls().slice(-2), [
            'POST /com.example.game/edits/EDIT1:commit',
            'POST /com.example.game/edits/EDIT1:commit?changesNotSentForReview=true',
        ])
    })

    test('an upload that fails deletes its edit, and says why by what Google Play means', () => {
        writeFileSync(aab, 'versionCode=8')
        rmSync(log, { force: true })
        const taken = upload()
        assert.equal(taken.data.code, 'version_code_taken')
        assert.match(taken.data.hint, /raise build in uno\.config\.json/)
        assert.deepEqual(calls(), [
            'POST /com.example.game/edits',
            'UPLOAD /com.example.game/edits/EDIT1/bundles',
            'DELETE /com.example.game/edits/EDIT1',
        ])

        writeFileSync(aab, 'versionCode=9')
        assert.equal(upload([], { FAKE_GOOGLE_WRONG_KEY: '1' }).data.code, 'wrong_key')
        assert.equal(upload([], { FAKE_GOOGLE_NO_PERMISSION: '1' }).data.code, 'no_permission')
        assert.equal(upload(['--package', 'com.example.other']).data.code, 'app_missing')
        // An app never published takes drafts only.
        rmSync(log, { force: true })
        assert.equal(upload([], { FAKE_GOOGLE_DRAFT_APP: '1' }).data.code, 'draft_app')
        assert.equal(calls().at(-1), 'DELETE /com.example.game/edits/EDIT1')
        assert.equal(upload(['--status', 'draft'], { FAKE_GOOGLE_DRAFT_APP: '1' }).code, 0)
    })

    test('with several keys, it uploads with the first whose service account sees the app', () => {
        keepKey('second@my-game-123.iam.gserviceaccount.com', upload_home)
        const uploaded = upload([], { FAKE_GOOGLE_INVITED: 'second@my-game-123.iam.gserviceaccount.com' })
        assert.equal(uploaded.code, 0, JSON.stringify(uploaded.data))
        assert.equal(uploaded.data.serviceAccount, 'second@my-game-123.iam.gserviceaccount.com')
    })

    test('the .aab is the one uno build makes of the project of the folder, and the package its applicationId', () => {
        const root = join(dir, 'aab-game')
        mkdirSync(join(root, 'platforms/android/app'), { recursive: true })
        mkdirSync(join(root, 'dist/build/android'), { recursive: true })
        writeFileSync(join(root, 'uno.config.json'), JSON.stringify({ dist: 'dist/' }))
        writeFileSync(join(root, 'platforms/android/settings.gradle'), "rootProject.name = 'my-game'\n")
        writeFileSync(
            join(root, 'platforms/android/app/build.gradle'),
            "android {\n    defaultConfig {\n        applicationId = 'com.example.game'\n    }\n}\n",
        )
        writeFileSync(join(root, 'dist/build/android/my-game.aab'), 'versionCode=10')
        const result = spawnSync(process.execPath, [UNO, 'submit', '--platform', 'android'], {
            cwd: root,
            encoding: 'utf8',
            env: {
                ...process.env,
                HOME: upload_home,
                FAKE_GOOGLE: '1',
                FAKE_GOOGLE_INVITED: 'second@my-game-123.iam.gserviceaccount.com',
                NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-google.mjs')}`,
            },
        })
        const last = JSON.parse(result.stdout.trim().split('\n').at(-1))
        assert.equal(last.type, 'result', result.stdout)
        assert.equal(last.data.aab, join(root, 'dist/build/android/my-game.aab'))
        assert.equal(last.data.versionCode, '10')
    })
})
