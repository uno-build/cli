// uno submit of iOS, run as a command with a home of its own and the Apple of fake-apple.mjs, and an xcrun of its
// own in place of altool, which says where it was called: an .ipa made here, signed with a profile made here, is
// checked, uploaded with the key of its team, and followed until Apple has processed it; and the builds of the app
// are listed with --action list.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import forge from 'node-forge'

const UNO = join(import.meta.dirname, '..', 'bin', 'uno.js')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uno-upload-ios-')))
after(() => rmSync(dir, { recursive: true, force: true }))

const TEAM = 'ABCDE12345'
const ISSUER = '57246542-96fe-1a63-e053-0824d011072a'
const DELIVERY = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e'

// An xcrun that answers as altool: the delivery id of an upload, and a build processed.
const bin = join(dir, 'bin')
mkdirSync(bin)
writeFileSync(
    join(bin, 'xcrun'),
    `#!/bin/sh
echo "$*" >> "${join(dir, 'altool.log')}"
case "$*" in
    *--upload-package*) echo '{"success-message":"No errors uploading","details":{"delivery-uuid":"${DELIVERY}"}}' ;;
    *--build-status*) echo "= BUILD-STATUS: VALID" ;;
esac
`,
)
chmodSync(join(bin, 'xcrun'), 0o755)

function submit(args, env = {}) {
    const result = spawnSync(process.execPath, [UNO, 'submit', '--platform', 'ios', ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: {
            ...process.env,
            HOME: join(dir, 'home'),
            PATH: `${bin}:${process.env.PATH}`,
            FAKE_APPLE: '1',
            NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-apple.mjs')}`,
            UNO_SUBMIT_POLL_SECONDS: '0.01',
            ...env,
        },
    })
    const events = result.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line))
    const last = events.at(-1)
    return { code: result.status, events, data: last.type === 'result' ? last.data : last }
}

// The team key of the team, kept as uno credentials keeps it: its .p8, by its SHA-256, and its record.
const CREDENTIALS = join(dir, 'home/.uno/credentials')
const INDEX = join(dir, 'home/.uno/credentials.json')
function keepKey() {
    const pem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' })
    const blob = createHash('sha256').update(pem).digest('hex')
    mkdirSync(CREDENTIALS, { recursive: true })
    writeFileSync(join(CREDENTIALS, blob), pem)
    const record = { id: randomUUID(), type: 'apple.api-key', project: null, blob, keyId: 'KEYONE0000', issuerId: ISSUER, team: TEAM, created: '2026-11-27' }
    writeFileSync(INDEX, JSON.stringify([record]))
}

// An .ipa of the distribution given: an app with its Info.plist and a profile of the team, signed as Apple's are.
function ipa(name, distribution) {
    const keys = forge.pki.rsa.generateKeyPair(1024)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = '01'
    cert.validity.notBefore = new Date(Date.now() - 864e5)
    cert.validity.notAfter = new Date(Date.now() + 365 * 864e5)
    cert.setSubject([{ name: 'commonName', value: `Apple Distribution: Game (${TEAM})` }])
    cert.setIssuer([{ name: 'commonName', value: 'Fake Apple' }])
    cert.sign(keys.privateKey)
    const devices = distribution === 'ad-hoc' ? '<key>ProvisionedDevices</key><array><string>X</string></array>' : ''
    const signed = forge.pkcs7.createSignedData()
    signed.content = forge.util.createBuffer(
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>Name</key><string>Game</string><key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date>
<key>DeveloperCertificates</key><array><data>${forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes())}</data></array>
<key>Entitlements</key><dict><key>application-identifier</key><string>${TEAM}.com.example.game</string>
<key>get-task-allow</key><false/></dict>${devices}</dict></plist>`,
        'utf8',
    )
    signed.addCertificate(cert)
    signed.addSigner({ key: keys.privateKey, certificate: cert, digestAlgorithm: forge.pki.oids.sha256 })
    signed.sign()
    const work = join(dir, name)
    const app = join(work, 'Payload/Game.app')
    mkdirSync(app, { recursive: true })
    writeFileSync(join(app, 'embedded.mobileprovision'), Buffer.from(forge.asn1.toDer(signed.toAsn1()).getBytes(), 'binary'))
    writeFileSync(
        join(app, 'Info.plist'),
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.example.game</string>
<key>CFBundleShortVersionString</key><string>1.0.0</string><key>CFBundleVersion</key><string>7</string></dict></plist>`,
    )
    spawnSync('zip', ['-qr', `../${name}.ipa`, 'Payload'], { cwd: work })
    return join(dir, `${name}.ipa`)
}

describe('uno submit of iOS', { skip: process.platform !== 'darwin' }, () => {
    test('an .ipa is checked, uploaded with the key of its team and followed until Apple has processed it', () => {
        const store = ipa('store', 'app-store')
        assert.equal(submit(['--file', store]).data.code, 'no_api_key')

        keepKey()

        assert.equal(submit(['--file', ipa('adhoc', 'ad-hoc')]).data.code, 'invalid_ipa')
        assert.equal(submit(['--file', store], { FAKE_APPLE_NO_APP: '1' }).data.code, 'app_missing')
        assert.equal(submit(['--file', store], { FAKE_APPLE_BUILD_TAKEN: '1' }).data.code, 'build_number_taken')

        const uploaded = submit(['--file', store])
        assert.equal(uploaded.code, 0, JSON.stringify(uploaded.data))
        assert.deepEqual(
            [uploaded.data.bundleId, uploaded.data.version, uploaded.data.buildNumber, uploaded.data.deliveryId],
            ['com.example.game', '1.0.0', '7', DELIVERY],
        )
        const altool = readFileSync(join(dir, 'altool.log'), 'utf8')
        assert.match(altool, /--upload-package .*store\.ipa --api-key KEYONE0000 --api-issuer 57246542/)
        // altool takes the key as Apple names it, out of a folder that is gone after.
        const [, p8] = altool.match(/--p8-file-path (\S+)/)
        assert.match(p8, /\/AuthKey_KEYONE0000\.p8$/)
        assert.ok(!existsSync(p8))

        const waited = submit(['--file', store, '--wait'])
        assert.equal(waited.code, 0, JSON.stringify(waited.data))
        assert.equal(waited.data.state, 'VALID')
        assert.ok(waited.events.some((event) => event.type === 'info' && event.text === 'Apple: VALID'))
    })
})

describe('uno submit --action list of iOS', () => {
    test('lists the builds of the app, the newest first, with where each one is', () => {
        const list = (args, env) => submit(['--action', 'list', '--bundle-id', 'com.example.game', ...args], env)
        rmSync(CREDENTIALS, { recursive: true, force: true })
        rmSync(INDEX, { force: true })
        assert.equal(list([]).data.code, 'no_api_key')

        keepKey()
        assert.equal(list([], { FAKE_APPLE_NO_APP: '1' }).data.code, 'app_missing')
        assert.deepEqual(list([], { FAKE_APPLE_NO_BUILDS: '1' }).data.builds, [])

        const listed = list([])
        assert.equal(listed.code, 0, JSON.stringify(listed.data))
        assert.deepEqual(listed.data.app, { id: 'APP1', name: 'Game', bundleId: 'com.example.game' })
        assert.equal(listed.data.issuerId, ISSUER)
        const [processing, tested] = listed.data.builds
        assert.deepEqual(
            [processing.version, processing.buildNumber, processing.processing, processing.appStore],
            ['1.0.0', '8', 'PROCESSING', null],
        )
        assert.deepEqual(tested, {
            id: 'BUILD7',
            version: '1.0.0',
            buildNumber: '7',
            uploaded: '2026-11-27T10:00:00.000Z',
            expires: '2027-02-25T10:00:00.000Z',
            expired: false,
            processing: 'VALID',
            testflight: { internal: 'IN_BETA_TESTING', external: 'READY_FOR_BETA_SUBMISSION' },
            appStore: { version: '1.0.0', state: 'WAITING_FOR_REVIEW' },
            url: 'https://appstoreconnect.apple.com/apps/APP1/testflight/ios/BUILD7',
        })
        // --file and --wait are of an upload.
        assert.equal(list(['--wait']).data.code, 'arg_not_applicable')
    })
})
