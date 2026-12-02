// uno credentials of iOS, run as a command with a home of its own, so that it never writes the credentials of the
// user: a certificate of the account and a provisioning profile of a project, both made here with node-forge, as
// Apple would make them but signed by themselves, imported, listed and removed; an iOS build that finds them; and the
// App Store Connect keys that fail before Apple is asked, since a key that Apple takes cannot be made here.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import forge from 'node-forge'
import { p12Opens } from '../lib/apple.js'

const UNO = join(import.meta.dirname, '..', 'bin', 'uno.js')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uno-credentials-ios-')))
const home = join(dir, 'home')
after(() => rmSync(dir, { recursive: true, force: true }))

const ID = '3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
const TEAM = 'ABCDE12345'
const BUNDLE = 'com.example.game'

// The folder of the files of the credentials of a home, and the records of the credentials.json next to it, or none.
const credentials = (own = home) => join(own, '.uno/credentials')
const index = (own = home) => join(own, '.uno/credentials.json')
const kept = (own = home) => (existsSync(index(own)) ? JSON.parse(readFileSync(index(own), 'utf8')) : [])

// Keeps a team key of App Store Connect in a home as uno credentials keeps it, without asking Apple: its .p8, by its
// SHA-256, and its record, which it returns.
function keepKey(own, { issuerId, keyId, team = null, created = '2026-11-27T00:00:00.000Z' }) {
    const pem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' })
    const blob = createHash('sha256').update(pem).digest('hex')
    mkdirSync(credentials(own), { recursive: true, mode: 0o700 })
    writeFileSync(join(credentials(own), blob), pem, { mode: 0o600 })
    const record = { id: randomUUID(), type: 'apple.api-key', project: null, blob, keyId, issuerId, team, created }
    writeFileSync(index(own), JSON.stringify([...kept(own), record]))
    return record
}

// Apple is the one of fake-apple.mjs, so that no test asks the real one.
const FAKE_APPLE = { FAKE_APPLE: '1', NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-apple.mjs')}` }

function uno(args, { cwd = dir, env = {} } = {}) {
    const result = spawnSync(process.execPath, [UNO, 'credentials', '--platform', 'ios', ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, HOME: home, ...FAKE_APPLE, ...env },
    })
    const events = result.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    const last = events.at(-1)
    return { code: result.status, events, data: last.type === 'result' ? last.data : last }
}

// A certificate of the name given and its key, signed by itself, valid for a year or until the date given.
function certificate(name, notAfter = new Date(Date.now() + 365 * 864e5)) {
    const keys = forge.pki.rsa.generateKeyPair(1024)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = '0a1b2c'
    cert.validity.notBefore = new Date(Date.now() - 864e5)
    cert.validity.notAfter = notAfter
    const subject = [
        { name: 'commonName', value: name },
        { name: 'organizationalUnitName', value: TEAM },
    ]
    cert.setSubject(subject)
    cert.setIssuer(subject)
    cert.sign(keys.privateKey)
    return { key: keys.privateKey, cert }
}

function writeP12(file, { key, cert }, password) {
    const p12 = forge.pkcs12.toPkcs12Asn1(key, [cert], password, { algorithm: '3des' })
    writeFileSync(file, Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary'))
}

// A provisioning profile of the distribution given, for the app id given, that includes the certificate given.
function writeProfile(file, { distribution, appId = BUNDLE, includes }) {
    const der = forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(includes.cert)).getBytes())
    const devices =
        distribution === 'app-development' || distribution === 'ad-hoc'
            ? '<key>ProvisionedDevices</key><array><string>00008150-000168A61445401C</string></array>'
            : ''
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Name</key><string>Game ${distribution}</string>
<key>UUID</key><string>a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d</string>
<key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date>
<key>DeveloperCertificates</key><array><data>${der}</data></array>
<key>Entitlements</key><dict>
<key>application-identifier</key><string>${TEAM}.${appId}</string>
<key>get-task-allow</key>${distribution === 'app-development' ? '<true/>' : '<false/>'}
</dict>
${devices}
</dict></plist>`
    const signed = forge.pkcs7.createSignedData()
    signed.content = forge.util.createBuffer(plist, 'utf8')
    signed.addCertificate(includes.cert)
    signed.addSigner({ key: includes.key, certificate: includes.cert, digestAlgorithm: forge.pki.oids.sha256 })
    signed.sign()
    writeFileSync(file, Buffer.from(forge.asn1.toDer(signed.toAsn1()).getBytes(), 'binary'))
}

// A project with an id and the bundle id of its Xcode project.
function project(name) {
    const root = join(dir, name)
    mkdirSync(join(root, 'platforms/ios/App.xcodeproj'), { recursive: true })
    mkdirSync(join(root, 'secret'), { recursive: true })
    writeFileSync(join(root, 'uno.config.json'), JSON.stringify({ id: ID, title: 'Game' }))
    writeFileSync(
        join(root, 'platforms/ios/App.xcodeproj/project.pbxproj'),
        `PRODUCT_BUNDLE_IDENTIFIER = ${BUNDLE};\n`,
    )
    return root
}

describe('uno credentials of iOS', () => {
    test('remove takes the id of a credential that uno keeps', () => {
        const certificate_path = join(dir, 'mine.p12')
        writeFileSync(certificate_path, 'mine')
        const removed = uno(['--type', 'certificate', '--action', 'remove', '--id', certificate_path])
        assert.equal(removed.code, 2)
        assert.equal(removed.data.arg, 'id')
        assert.ok(existsSync(certificate_path))
        for (const type of ['certificate', 'profile', 'api-key']) {
            assert.equal(uno(['--type', type, '--action', 'remove', '--id', randomUUID()]).data.code, 'not_found', type)
        }
    })

    test('a certificate is imported with its password, once, and listed and removed', () => {
        const source = join(dir, 'dist.p12')
        writeP12(source, certificate(`Apple Distribution: Game (${TEAM})`), 'pw1234')
        assert.equal(
            uno(['--type', 'certificate', '--action', 'import', '--file', source], {
                env: { UNO_CERTIFICATE_PASSWORD: 'wrong' },
            }).data.code,
            'invalid_credentials',
        )
        writeFileSync(join(dir, 'dist.password'), 'pw1234\n')
        const imported = uno(['--type', 'certificate', '--action', 'import', '--file', source])
        assert.equal(imported.code, 0, JSON.stringify(imported.data))
        assert.equal(imported.data.type, 'apple.certificate')
        assert.equal(imported.data.kind, 'distribution')
        assert.equal(imported.data.team, TEAM)
        assert.match(imported.data.sha1, /^[0-9A-F]{40}$/)
        const blob = join(credentials(), imported.data.blob)
        assert.deepEqual(readFileSync(blob), readFileSync(source))
        assert.equal(statSync(blob).mode & 0o777, 0o600)
        assert.equal(imported.data.password, undefined)
        assert.equal(kept().find((record) => record.id === imported.data.id).password, 'pw1234')
        assert.equal(
            uno(['--type', 'certificate', '--action', 'import', '--file', source]).data.code,
            'credentials_exist',
        )
        const listed = uno(['--type', 'certificate', '--action', 'list']).data.certificates
        assert.deepEqual(
            listed.map((certificate) => certificate.sha1),
            [imported.data.sha1],
        )
        // A copy of it, with its password next to it, as import takes them.
        const out = join(dir, 'exported-certificate')
        mkdirSync(out)
        const exported = uno(['--type', 'certificate', '--action', 'export', '--id', imported.data.id, '--dir', out])
        assert.equal(exported.code, 0, JSON.stringify(exported.data))
        assert.equal(exported.data.file, join(out, `apple-distribution-${imported.data.sha1.slice(0, 8)}.p12`))
        assert.deepEqual(readFileSync(exported.data.file), readFileSync(source))
        assert.equal(readFileSync(exported.data.passwordFile, 'utf8'), 'pw1234\n')

        const removed = uno(['--type', 'certificate', '--action', 'remove', '--id', imported.data.id])
        assert.equal(removed.code, 0)
        assert.ok(!existsSync(blob))
        assert.deepEqual(kept(), [])
    })

    test('a certificate that is not of Apple, or expired, is not imported', () => {
        const other = join(dir, 'other.p12')
        writeP12(other, certificate('Someone'), '')
        assert.equal(
            uno(['--type', 'certificate', '--action', 'import', '--file', other]).data.code,
            'invalid_credentials',
        )
        const expired = join(dir, 'expired.p12')
        writeP12(expired, certificate(`Apple Development: Game (${TEAM})`, new Date(Date.now() - 1000)), '')
        assert.equal(
            uno(['--type', 'certificate', '--action', 'import', '--file', expired]).data.code,
            'invalid_credentials',
        )
    })

    test(
        'a profile is of a project and its distribution, and a build signs with it and the certificate it includes',
        { skip: process.platform !== 'darwin' },
        async () => {
            const root = project('game')
            const signer = certificate(`Apple Distribution: Game (${TEAM})`)
            writeP12(join(root, 'secret/dist.p12'), signer, '')
            writeProfile(join(root, 'secret/other.mobileprovision'), {
                distribution: 'ad-hoc',
                appId: 'com.example.other',
                includes: signer,
            })
            assert.equal(
                uno(['--type', 'profile', '--action', 'import', '--file', 'secret/other.mobileprovision'], {
                    cwd: root,
                }).data.code,
                'invalid_credentials',
            )

            writeProfile(join(root, 'secret/adhoc.mobileprovision'), { distribution: 'ad-hoc', includes: signer })
            const imported = uno(['--type', 'profile', '--action', 'import', '--file', 'secret/adhoc.mobileprovision'], {
                cwd: root,
            })
            assert.equal(imported.code, 0, JSON.stringify(imported.data))
            assert.equal(imported.data.type, 'apple.profile')
            assert.equal(imported.data.platform, 'ios')
            assert.equal(imported.data.distribution, 'ad-hoc')
            assert.equal(imported.data.project, ID)
            assert.equal(imported.data.devices.length, 1)
            assert.equal(imported.data.certificate, null)
            assert.ok(imported.events.some((event) => event.type === 'warn'))
            const blob = join(credentials(), imported.data.blob)
            assert.equal(statSync(blob).mode & 0o777, 0o600)
            assert.equal(
                uno(['--type', 'profile', '--action', 'import', '--file', 'secret/adhoc.mobileprovision'], {
                    cwd: root,
                }).data.code,
                'credentials_exist',
            )

            const kept_certificate = uno(['--type', 'certificate', '--action', 'import', '--file', 'secret/dist.p12'], {
                cwd: root,
            }).data
            const listed = uno(['--type', 'profile', '--action', 'list'], { cwd: root }).data.profiles
            assert.deepEqual(
                listed.map(({ distribution, certificate }) => ({ distribution, certificate })),
                [{ distribution: 'ad-hoc', certificate: kept_certificate.id }],
            )

            // The build finds both, in the home of the tests, or signs with the certificate given, which the profile
            // must include.
            const other = join(root, 'secret/other.p12')
            writeP12(other, certificate(`Apple Distribution: Other (${TEAM})`), '')
            const outside = uno(['--type', 'certificate', '--action', 'import', '--file', other]).data
            const signing = (options) =>
                spawnSync(
                    process.execPath,
                    [
                        '--input-type=module',
                        '-e',
                        `const { signingFor } = await import(${JSON.stringify(join(import.meta.dirname, '../commands/build/ios/credentials.mjs'))})
                         try {
                             const { signer, profile } = await signingFor(${JSON.stringify({ distribution: 'ad-hoc', managed: true, ...options })}, ${JSON.stringify(BUNDLE)}, ${JSON.stringify(dir)}, () => ${JSON.stringify(ID)})
                             console.log(JSON.stringify({ sha1: signer.sha1, saved: profile.saved, type: profile.type }))
                         } catch (error) {
                             console.log(JSON.stringify({ code: error.code }))
                         }`,
                    ],
                    { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home } },
                )
            const found = signing({})
            assert.equal(found.status, 0, found.stderr)
            assert.deepEqual(JSON.parse(found.stdout), { sha1: kept_certificate.sha1, saved: true, type: 'ad-hoc' })
            assert.equal(JSON.parse(signing({ certificate: kept_certificate.id }).stdout).sha1, kept_certificate.sha1)
            assert.equal(JSON.parse(signing({ certificate: outside.id }).stdout).code, 'signing_failed')
            uno(['--type', 'certificate', '--action', 'remove', '--id', outside.id])

            // A copy of it, named by its project and its distribution, which has no password.
            const out = join(dir, 'exported-profile')
            mkdirSync(out)
            const exported = uno(['--type', 'profile', '--action', 'export', '--id', imported.data.id, '--dir', out])
            assert.equal(exported.code, 0, JSON.stringify(exported.data))
            assert.equal(exported.data.file, join(out, 'game-ad-hoc.mobileprovision'))
            assert.equal(exported.data.passwordFile, null)
            assert.deepEqual(readFileSync(exported.data.file), readFileSync(join(root, 'secret/adhoc.mobileprovision')))

            const removed = uno(['--type', 'profile', '--action', 'remove', '--id', imported.data.id])
            assert.equal(removed.code, 0)
            assert.ok(!existsSync(blob))
            uno(['--type', 'certificate', '--action', 'remove', '--id', kept_certificate.id])
            assert.deepEqual(kept(), [])
        },
    )

    test('an App Store Connect key that is not one, or of a team that has one, is not imported, and one kept is listed and removed', () => {
        const ISSUER = '57246542-96fe-1a63-e053-0824d011072a'
        const pem = (type, options) =>
            generateKeyPairSync(type, options).privateKey.export({ type: 'pkcs8', format: 'pem' })
        const p8 = join(dir, 'AuthKey_ABCDE12345.p8')
        writeFileSync(p8, pem('ec', { namedCurve: 'prime256v1' }))
        const importing = (file, ...args) =>
            uno(['--type', 'api-key', '--action', 'import', '--file', file, ...args])

        assert.equal(importing(p8).data.arg, 'issuer-id')
        assert.equal(importing(p8, '--issuer-id', 'team').data.arg, 'issuer-id')
        const unnamed = join(dir, 'key.p8')
        writeFileSync(unnamed, pem('ec', { namedCurve: 'prime256v1' }))
        assert.equal(importing(unnamed, '--issuer-id', ISSUER).data.arg, 'key-id')
        assert.equal(importing(unnamed, '--issuer-id', ISSUER, '--key-id', 'abc').data.arg, 'key-id')
        const rsa = join(dir, 'AuthKey_RSA0000000.p8')
        writeFileSync(rsa, pem('rsa', { modulusLength: 2048 }))
        assert.equal(importing(rsa, '--issuer-id', ISSUER).data.code, 'invalid_key')
        const text = join(dir, 'AuthKey_TEXT000000.p8')
        writeFileSync(text, 'not a key')
        assert.equal(importing(text, '--issuer-id', ISSUER).data.code, 'invalid_key')

        // One kept, as an import would keep it: the team has a key, so another fails until it is removed.
        const key = keepKey(home, { issuerId: ISSUER, keyId: 'KEPT000000' })
        assert.equal(importing(p8, '--issuer-id', ISSUER).data.code, 'credentials_exist')
        // Its team, which it was kept without, is found in Apple, and kept.
        assert.deepEqual(uno(['--type', 'api-key', '--action', 'list']).data, { apiKeys: [{ ...key, team: TEAM }] })
        assert.equal(kept().find((record) => record.id === key.id).team, TEAM)

        // A copy of it, named as Apple names it, with the issuer id that import asks in the result.
        const out = join(dir, 'exported-key')
        mkdirSync(out)
        const exported = uno(['--type', 'api-key', '--action', 'export', '--id', key.id, '--dir', out])
        assert.equal(exported.code, 0, JSON.stringify(exported.data))
        assert.equal(exported.data.file, join(out, 'AuthKey_KEPT000000.p8'))
        assert.equal(exported.data.passwordFile, null)
        assert.equal(exported.data.issuerId, ISSUER)
        assert.deepEqual(readFileSync(exported.data.file), readFileSync(join(credentials(), key.blob)))

        const removing = (id) => uno(['--type', 'api-key', '--action', 'remove', '--id', id])
        assert.equal(removing(p8).data.arg, 'id')
        assert.ok(existsSync(p8))
        assert.equal(removing(key.id).code, 0)
        assert.ok(!existsSync(join(credentials(), key.blob)))
        assert.deepEqual(uno(['--type', 'api-key', '--action', 'list']).data, { apiKeys: [] })
        assert.equal(uno(['--type', 'api-key', '--action', 'create']).data.arg, 'action')
    })

    test('a certificate is created by Apple with the key of its team, kept, and revoked when it cannot be', () => {
        // A home of its own, with no key yet, and Apple played by fake-apple.mjs.
        const own = join(dir, 'create-home')
        const log = join(dir, 'apple.log')
        const env = {
            HOME: own,
            FAKE_APPLE_LOG: log,
            FAKE_APPLE_STATE: join(dir, 'apple.json'),
        }
        const creating = (...args) =>
            uno(['--type', 'certificate', '--action', 'create', ...args], { env })
        const keep = (issuerId, keyId, created) => keepKey(own, { issuerId, keyId, created })
        const FIRST = '57246542-96fe-1a63-e053-0824d011072a'
        const SECOND = '69a6de70-03db-47e3-e053-5b8c7c11a4d1'

        assert.equal(creating().data.arg, 'kind')
        assert.equal(creating('--kind', 'distribution').data.code, 'no_api_key')

        // One of a team whose key uno does not keep, like one sent from another account, is listed as such.
        const sent = join(dir, 'sent.p12')
        writeP12(sent, certificate(`Apple Distribution: Other (${TEAM})`), '')
        const other = uno(['--type', 'certificate', '--action', 'import', '--file', sent], { env })
        assert.equal(other.data.appleId, null)
        assert.equal(uno(['--type', 'certificate', '--action', 'list'], { env }).data.certificates[0].status, 'no_key')
        uno(['--type', 'certificate', '--action', 'remove', '--id', other.data.id], { env })

        keep(FIRST, 'KEYONE0000', '2026-11-27T00:00:01.000Z')
        const created = creating('--kind', 'distribution')
        assert.equal(created.code, 0, JSON.stringify(created.data))
        assert.equal(created.data.kind, 'distribution')
        assert.equal(created.data.team, TEAM)
        assert.equal(created.data.name, `Apple Distribution: Game (${TEAM})`)
        const blob = join(credentials(own), created.data.blob)
        assert.equal(statSync(blob).mode & 0o777, 0o600)
        const info = kept(own).find((record) => record.id === created.data.id)
        assert.deepEqual(Object.keys(info), [
            'id',
            'type',
            'project',
            'blob',
            'sha1',
            'kind',
            'name',
            'team',
            'serialNumber',
            'appleId',
            'password',
            'expires',
            'created',
        ])
        assert.match(info.serialNumber, /^7F[0-9A-F]+$/)
        assert.equal(info.appleId, 'CERT000001')
        assert.equal(created.data.appleId, 'CERT000001')
        assert.equal(p12Opens(blob, info.password), true)
        const listing = () =>
            uno(['--type', 'certificate', '--action', 'list'], { env }).data.certificates.map(
                ({ sha1, appleId, status }) => ({ sha1, appleId, status }),
            )
        assert.deepEqual(listing(), [{ sha1: created.data.sha1, appleId: 'CERT000001', status: 'active' }])

        // One revoked in Apple is no longer there, among the others of its team.
        const state = join(dir, 'apple.json')
        const [only] = JSON.parse(readFileSync(state, 'utf8'))
        writeFileSync(state, JSON.stringify([{ ...only, id: 'OTHER00001', attributes: { ...only.attributes, serialNumber: '01' } }]))
        assert.deepEqual(listing(), [{ sha1: created.data.sha1, appleId: 'CERT000001', status: 'revoked' }])
        // The team of the key is known, so one is revoked also when its team has no certificate left in Apple.
        writeFileSync(state, '[]')
        assert.deepEqual(listing(), [{ sha1: created.data.sha1, appleId: 'CERT000001', status: 'revoked' }])
        // What Apple says is not kept: without a network it is not known, with its id in Apple, which is.
        assert.deepEqual(
            uno(['--type', 'certificate', '--action', 'list'], { env: { ...env, FAKE_APPLE_UNREACHABLE: '1' } }).data.certificates.map(
                ({ appleId, status }) => ({ appleId, status }),
            ),
            [{ appleId: 'CERT000001', status: 'unknown' }],
        )
        assert.equal(info.status, undefined)
        assert.equal(uno(['--type', 'certificate', '--action', 'list', '--offline'], { env }).data.code, 'usage')
        writeFileSync(state, JSON.stringify([only]))

        // Imported again, it gets its id from Apple too.
        const copy = join(dir, 'created.p12')
        writeFileSync(copy, readFileSync(blob))
        uno(['--type', 'certificate', '--action', 'remove', '--id', created.data.id], { env })
        assert.ok(!existsSync(blob))
        const imported = uno(['--type', 'certificate', '--action', 'import', '--file', copy], {
            env: { ...env, UNO_CERTIFICATE_PASSWORD: info.password },
        })
        assert.equal(imported.data.appleId, 'CERT000001', JSON.stringify(imported.data))
        // The same file again, now kept, by the same SHA-256.
        assert.equal(imported.data.blob, created.data.blob)

        keep(SECOND, 'KEYTWO0000', '2026-11-27T00:00:02.000Z')
        const ambiguous = creating('--kind', 'development')
        assert.equal(ambiguous.data.code, 'missing_arg')
        assert.deepEqual(
            ambiguous.data.options.map(({ value }) => value),
            [FIRST, SECOND],
        )
        assert.equal(creating('--kind', 'development', '--issuer-id', '00000000-0000-0000-0000-000000000000').data.arg, 'issuer-id')
        const development = creating('--kind', 'development', '--issuer-id', SECOND)
        assert.equal(development.code, 0, JSON.stringify(development.data))
        assert.equal(development.data.kind, 'development')

        // Apple refuses it when the team has as many as it allows; and one that cannot be kept, here because the
        // folder of the credentials cannot be written, is revoked.
        assert.equal(
            uno(['--type', 'certificate', '--action', 'create', '--kind', 'distribution', '--issuer-id', FIRST], {
                env: { ...env, FAKE_APPLE_STATUS: '409' },
            }).data.code,
            'certificate_limit',
        )
        writeFileSync(log, '')
        chmodSync(credentials(own), 0o500)
        const unkept = creating('--kind', 'distribution', '--issuer-id', FIRST)
        chmodSync(credentials(own), 0o700)
        assert.equal(unkept.data.code, 'credentials_unwritable')
        assert.match(readFileSync(log, 'utf8'), /^POST \/certificates\nDELETE \/certificates\/CERT000003\n$/)

        // A key imported gets the team of its bundle ids, and those kept without one got it from their certificates.
        const THIRD = '7d1f3c2a-1b2c-4d3e-8f9a-0b1c2d3e4f5a'
        const p8 = join(dir, 'AuthKey_KEYTHREE00.p8')
        writeFileSync(p8, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }))
        const key = uno(['--type', 'api-key', '--action', 'import', '--file', p8, '--issuer-id', THIRD], { env })
        assert.equal(key.data.team, TEAM, JSON.stringify(key.data))
        assert.deepEqual(
            uno(['--type', 'api-key', '--action', 'list'], { env }).data.apiKeys.map(({ keyId, team }) => ({ keyId, team })),
            [
                { keyId: 'KEYONE0000', team: TEAM },
                { keyId: 'KEYTWO0000', team: TEAM },
                { keyId: 'KEYTHREE00', team: TEAM },
            ],
        )
    })

    test(
        'a profile is created by Apple for the project, with the certificate of its kind and the devices of the team, once',
        { skip: process.platform !== 'darwin' },
        () => {
            const own = join(dir, 'profile-home')
            const env = { HOME: own, FAKE_APPLE_STATE: join(dir, 'apple-profiles.json') }
            const root = project('created-profiles')
            const run = (args, extra = {}) => uno(args, { cwd: root, env: { ...env, ...extra } })
            const creating = (...args) => run(['--type', 'profile', '--action', 'create', ...args])

            assert.equal(creating().data.arg, 'distribution')
            assert.equal(creating('--distribution', 'app-store').data.code, 'no_certificate')

            // A key of the team, and a certificate of each kind made with it.
            keepKey(own, { issuerId: '57246542-96fe-1a63-e053-0824d011072a', keyId: 'KEYONE0000' })
            const distribution = run(['--type', 'certificate', '--action', 'create', '--kind', 'distribution']).data
            const development = run(['--type', 'certificate', '--action', 'create', '--kind', 'development']).data

            const store = creating('--distribution', 'app-store')
            assert.equal(store.code, 0, JSON.stringify(store.data))
            assert.equal(store.data.distribution, 'app-store')
            assert.equal(store.data.appId, BUNDLE)
            assert.equal(store.data.certificate, distribution.id)
            assert.equal(store.data.appleId, 'PROF-IOS_APP_STORE')
            assert.equal(store.data.devices.length, 0)
            assert.deepEqual(Object.keys(kept(own).find((record) => record.id === store.data.id)), [
                'id',
                'type',
                'platform',
                'project',
                'blob',
                'distribution',
                'name',
                'uuid',
                'team',
                'appId',
                'appleId',
                'certificates',
                'devices',
                'expires',
                'created',
            ])
            assert.equal(creating('--distribution', 'app-store').data.code, 'credentials_exist')

            assert.equal(creating('--distribution', 'ad-hoc', '--certificate', development.id).data.arg, 'certificate')
            assert.equal(
                run(['--type', 'profile', '--action', 'create', '--distribution', 'ad-hoc'], { FAKE_APPLE_NO_DEVICES: '1' }).data.code,
                'no_devices',
            )
            const debug = creating('--distribution', 'app-development')
            assert.equal(debug.code, 0, JSON.stringify(debug.data))
            assert.equal(debug.data.certificate, development.id)
            assert.equal(debug.data.devices.length, 1)

            // With two of a kind, it has to be given.
            run(['--type', 'certificate', '--action', 'create', '--kind', 'distribution'])
            const ambiguous = creating('--distribution', 'ad-hoc')
            assert.equal(ambiguous.data.code, 'missing_arg')
            assert.equal(ambiguous.data.options.length, 2)
            const adhoc = creating('--distribution', 'ad-hoc', '--certificate', distribution.id)
            assert.equal(adhoc.code, 0, JSON.stringify(adhoc.data))
            assert.equal(adhoc.data.certificate, distribution.id)

            // list gives the certificate of each as Apple has it, also when uno does not keep it, and revoked.
            const signers = (...args) =>
                Object.fromEntries(
                    run(['--type', 'profile', '--action', 'list', ...args]).data.profiles.map((profile) => [
                        profile.distribution,
                        [profile.certificate, profile.certificateAppleId, profile.certificateStatus],
                    ]),
                )
            assert.deepEqual(signers()['app-store'], [distribution.id, distribution.appleId, 'active'])
            run(['--type', 'certificate', '--action', 'remove', '--id', distribution.id])
            assert.deepEqual(signers()['app-store'], [null, distribution.appleId, 'active'])
            const state = join(dir, 'apple-profiles.json')
            writeFileSync(
                state,
                JSON.stringify(JSON.parse(readFileSync(state, 'utf8')).filter(({ id }) => id !== distribution.appleId)),
            )
            // Revoked, and not kept, its id in Apple is no longer known: the profile keeps only its SHA-1.
            assert.deepEqual(signers()['app-store'], [null, null, 'revoked'])
            assert.deepEqual(signers()['app-development'], [development.id, development.appleId, 'active'])

            // And the profile itself, by its UUID: its id, and whether Apple has it, invalid or not at all.
            const profiles = () =>
                Object.fromEntries(
                    run(['--type', 'profile', '--action', 'list']).data.profiles.map((profile) => [
                        profile.distribution,
                        [profile.appleId, profile.status],
                    ]),
                )
            assert.deepEqual(profiles()['ad-hoc'], ['PROF-IOS_APP_ADHOC', 'active'])
            const made = `${state}.profiles`
            const invalid = JSON.parse(readFileSync(made, 'utf8')).map((profile) =>
                profile.id === 'PROF-IOS_APP_ADHOC'
                    ? { ...profile, attributes: { ...profile.attributes, profileState: 'INVALID' } }
                    : profile,
            )
            writeFileSync(made, JSON.stringify(invalid))
            assert.deepEqual(profiles()['ad-hoc'], ['PROF-IOS_APP_ADHOC', 'invalid'])
            writeFileSync(made, JSON.stringify(invalid.filter((profile) => profile.id !== 'PROF-IOS_APP_ADHOC')))
            assert.deepEqual(profiles()['ad-hoc'], ['PROF-IOS_APP_ADHOC', 'deleted'])

            // Without a network, list works, with a warning, without what Apple says, which is not kept, and with the
            // ids in Apple, which are.
            const offline = (type) => run(['--type', type, '--action', 'list'], { FAKE_APPLE_UNREACHABLE: '1' })
            const unreachable = offline('profile')
            assert.equal(unreachable.code, 0)
            assert.ok(unreachable.events.some((event) => event.type === 'warn'))
            const adhoc_offline = unreachable.data.profiles.find((profile) => profile.distribution === 'ad-hoc')
            assert.deepEqual(
                [adhoc_offline.appleId, adhoc_offline.status, adhoc_offline.certificateStatus],
                ['PROF-IOS_APP_ADHOC', 'unknown', 'unknown'],
            )
            assert.equal(offline('certificate').code, 0)
            assert.equal(offline('api-key').code, 0)
        },
    )
})
