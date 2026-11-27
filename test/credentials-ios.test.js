// uno credentials of iOS, run as a command with a home of its own, so that it never writes the credentials of the
// user: a certificate of the account and a provisioning profile of a project, both made here with node-forge, as
// Apple would make them but signed by themselves, imported, listed and removed; an iOS build that finds them; and the
// App Store Connect keys that fail before Apple is asked, since a key that Apple takes cannot be made here.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import {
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
        distribution === 'development' || distribution === 'ad-hoc'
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
<key>get-task-allow</key>${distribution === 'development' ? '<true/>' : '<false/>'}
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
    test('remove takes only what uno keeps', () => {
        const certificate_path = join(dir, 'mine.p12')
        writeFileSync(certificate_path, 'mine')
        const removed = uno(['--type', 'certificate', '--action', 'remove', '--certificate-path', certificate_path])
        assert.equal(removed.code, 2)
        assert.equal(removed.data.arg, 'certificate-path')
        assert.ok(existsSync(certificate_path))
        assert.equal(
            uno(['--type', 'profile', '--action', 'remove', '--profile-path', join(dir, 'App.mobileprovision')]).data
                .arg,
            'profile-path',
        )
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
        assert.equal(imported.data.kind, 'distribution')
        assert.equal(imported.data.team, TEAM)
        assert.match(imported.data.sha1, /^[0-9A-F]{40}$/)
        assert.equal(statSync(imported.data.file).mode & 0o777, 0o600)
        assert.equal(imported.data.password, undefined)
        assert.equal(
            uno(['--type', 'certificate', '--action', 'import', '--file', source]).data.code,
            'credentials_exist',
        )
        const listed = uno(['--type', 'certificate', '--action', 'list']).data.certificates
        assert.deepEqual(
            listed.map((certificate) => certificate.sha1),
            [imported.data.sha1],
        )
        const removed = uno(['--type', 'certificate', '--action', 'remove', '--certificate-path', imported.data.file])
        assert.equal(removed.code, 0)
        assert.ok(!existsSync(imported.data.file))
        assert.ok(!existsSync(imported.data.file.replace(/\.p12$/, '.json')))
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
            assert.equal(imported.data.distribution, 'ad-hoc')
            assert.equal(imported.data.id, ID)
            assert.equal(imported.data.devices, 1)
            assert.equal(imported.data.certificate, null)
            assert.ok(imported.events.some((event) => event.type === 'warn'))
            assert.equal(statSync(imported.data.file).mode & 0o777, 0o600)
            assert.equal(
                uno(['--type', 'profile', '--action', 'import', '--file', 'secret/adhoc.mobileprovision'], {
                    cwd: root,
                }).data.code,
                'credentials_exist',
            )

            const kept = uno(['--type', 'certificate', '--action', 'import', '--file', 'secret/dist.p12'], {
                cwd: root,
            }).data
            const listed = uno(['--type', 'profile', '--action', 'list'], { cwd: root }).data.profiles
            assert.deepEqual(
                listed.map(({ distribution, certificate }) => ({ distribution, certificate })),
                [{ distribution: 'ad-hoc', certificate: kept.sha1 }],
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
            assert.deepEqual(JSON.parse(found.stdout), { sha1: kept.sha1, saved: true, type: 'ad-hoc' })
            assert.equal(JSON.parse(signing({ 'certificate-path': kept.file }).stdout).sha1, kept.sha1)
            assert.equal(JSON.parse(signing({ 'certificate-path': outside.file }).stdout).code, 'signing_failed')
            uno(['--type', 'certificate', '--action', 'remove', '--certificate-path', outside.file])

            const removed = uno(['--type', 'profile', '--action', 'remove', '--profile-path', imported.data.file])
            assert.equal(removed.code, 0)
            assert.ok(!existsSync(join(home, '.uno/credentials/projects', ID)))
            uno(['--type', 'certificate', '--action', 'remove', '--certificate-path', kept.file])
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
        const keys = join(home, '.uno/credentials/apple/api-keys')
        mkdirSync(keys, { recursive: true })
        const kept = join(keys, `${ISSUER}.p8`)
        writeFileSync(kept, pem('ec', { namedCurve: 'prime256v1' }))
        const info = { keyId: 'KEPT000000', issuerId: ISSUER, created: '2026-11-27T00:00:00.000Z' }
        writeFileSync(kept.replace(/\.p8$/, '.json'), JSON.stringify(info))
        assert.equal(importing(p8, '--issuer-id', ISSUER).data.code, 'credentials_exist')
        // Its team, which it was kept without, is found in Apple.
        assert.deepEqual(uno(['--type', 'api-key', '--action', 'list']).data, {
            apiKeys: [{ file: kept, ...info, teamId: TEAM }],
        })

        const removing = (file) => uno(['--type', 'api-key', '--action', 'remove', '--key-path', file])
        assert.equal(removing(p8).data.arg, 'key-path')
        assert.ok(existsSync(p8))
        assert.equal(removing(kept).code, 0)
        assert.ok(!existsSync(kept))
        assert.ok(!existsSync(kept.replace(/\.p8$/, '.json')))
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
        const keep = (issuer, keyId) => {
            const keys = join(own, '.uno/credentials/apple/api-keys')
            mkdirSync(keys, { recursive: true })
            const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
            writeFileSync(join(keys, `${issuer}.p8`), key.privateKey.export({ type: 'pkcs8', format: 'pem' }))
            writeFileSync(join(keys, `${issuer}.json`), JSON.stringify({ keyId, issuerId: issuer, created: '2026-11-27' }))
        }
        const FIRST = '57246542-96fe-1a63-e053-0824d011072a'
        const SECOND = '69a6de70-03db-47e3-e053-5b8c7c11a4d1'

        assert.equal(creating().data.arg, 'kind')
        assert.equal(creating('--kind', 'distribution').data.code, 'no_api_key')

        // One of a team whose key uno does not keep, like one sent from another account, is listed as such.
        const sent = join(dir, 'sent.p12')
        writeP12(sent, certificate(`Apple Distribution: Other (${TEAM})`), '')
        const other = uno(['--type', 'certificate', '--action', 'import', '--file', sent], { env })
        assert.equal(other.data.certificateId, null)
        assert.equal(uno(['--type', 'certificate', '--action', 'list'], { env }).data.certificates[0].status, 'no_key')
        uno(['--type', 'certificate', '--action', 'remove', '--certificate-path', other.data.file], { env })

        keep(FIRST, 'KEYONE0000')
        const created = creating('--kind', 'distribution')
        assert.equal(created.code, 0, JSON.stringify(created.data))
        assert.equal(created.data.kind, 'distribution')
        assert.equal(created.data.team, TEAM)
        assert.equal(created.data.name, `Apple Distribution: Game (${TEAM})`)
        assert.equal(statSync(created.data.file).mode & 0o777, 0o600)
        const info = JSON.parse(readFileSync(created.data.file.replace(/\.p12$/, '.json'), 'utf8'))
        assert.match(info.serialNumber, /^7F[0-9A-F]+$/)
        assert.equal(info.certificateId, 'CERT000001')
        assert.equal(created.data.certificateId, 'CERT000001')
        assert.equal(p12Opens(created.data.file, info.password), true)
        const listing = () =>
            uno(['--type', 'certificate', '--action', 'list'], { env }).data.certificates.map(
                ({ sha1, certificateId, status }) => ({ sha1, certificateId, status }),
            )
        assert.deepEqual(listing(), [{ sha1: created.data.sha1, certificateId: 'CERT000001', status: 'active' }])

        // One revoked in Apple is no longer there, among the others of its team.
        const state = join(dir, 'apple.json')
        const [only] = JSON.parse(readFileSync(state, 'utf8'))
        writeFileSync(state, JSON.stringify([{ ...only, id: 'OTHER00001', attributes: { ...only.attributes, serialNumber: '01' } }]))
        assert.deepEqual(listing(), [{ sha1: created.data.sha1, certificateId: 'CERT000001', status: 'revoked' }])
        // The team of the key is known, so one is revoked also when its team has no certificate left in Apple.
        writeFileSync(state, '[]')
        assert.deepEqual(listing(), [{ sha1: created.data.sha1, certificateId: 'CERT000001', status: 'revoked' }])
        // Offline, as it was last asked, without asking Apple.
        writeFileSync(log, '')
        assert.equal(
            uno(['--type', 'certificate', '--action', 'list', '--offline'], { env }).data.certificates[0].status,
            'revoked',
        )
        assert.equal(readFileSync(log, 'utf8'), '')
        writeFileSync(state, JSON.stringify([only]))

        // Imported again, it gets its id from Apple too.
        const copy = join(dir, 'created.p12')
        writeFileSync(copy, readFileSync(created.data.file))
        uno(['--type', 'certificate', '--action', 'remove', '--certificate-path', created.data.file], { env })
        const imported = uno(['--type', 'certificate', '--action', 'import', '--file', copy], {
            env: { ...env, UNO_CERTIFICATE_PASSWORD: info.password },
        })
        assert.equal(imported.data.certificateId, 'CERT000001', JSON.stringify(imported.data))

        keep(SECOND, 'KEYTWO0000')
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
        // folder of the certificates is a file, is revoked.
        assert.equal(
            uno(['--type', 'certificate', '--action', 'create', '--kind', 'distribution', '--issuer-id', FIRST], {
                env: { ...env, FAKE_APPLE_STATUS: '409' },
            }).data.code,
            'certificate_limit',
        )
        writeFileSync(log, '')
        const certificates = join(own, '.uno/credentials/apple/certificates')
        rmSync(certificates, { recursive: true })
        mkdirSync(join(own, '.uno/credentials/apple'), { recursive: true })
        writeFileSync(certificates, 'not a folder')
        assert.notEqual(creating('--kind', 'distribution', '--issuer-id', FIRST).code, 0)
        assert.match(readFileSync(log, 'utf8'), /^POST \/certificates\nDELETE \/certificates\/CERT000003\n$/)

        // A key imported gets the team of its bundle ids, and those kept without one got it from their certificates.
        const THIRD = '7d1f3c2a-1b2c-4d3e-8f9a-0b1c2d3e4f5a'
        const p8 = join(dir, 'AuthKey_KEYTHREE00.p8')
        writeFileSync(p8, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }))
        const key = uno(['--type', 'api-key', '--action', 'import', '--file', p8, '--issuer-id', THIRD], { env })
        assert.equal(key.data.teamId, TEAM, JSON.stringify(key.data))
        assert.deepEqual(
            uno(['--type', 'api-key', '--action', 'list'], { env }).data.apiKeys.map(({ keyId, teamId }) => ({ keyId, teamId })),
            [
                { keyId: 'KEYONE0000', teamId: TEAM },
                { keyId: 'KEYTWO0000', teamId: TEAM },
                { keyId: 'KEYTHREE00', teamId: TEAM },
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
            const keys = join(own, '.uno/credentials/apple/api-keys')
            mkdirSync(keys, { recursive: true })
            const ISSUER = '57246542-96fe-1a63-e053-0824d011072a'
            writeFileSync(
                join(keys, `${ISSUER}.p8`),
                generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
            )
            writeFileSync(join(keys, `${ISSUER}.json`), JSON.stringify({ keyId: 'KEYONE0000', issuerId: ISSUER, created: '2026-11-27' }))
            const distribution = run(['--type', 'certificate', '--action', 'create', '--kind', 'distribution']).data
            const development = run(['--type', 'certificate', '--action', 'create', '--kind', 'development']).data

            const store = creating('--distribution', 'app-store')
            assert.equal(store.code, 0, JSON.stringify(store.data))
            assert.equal(store.data.distribution, 'app-store')
            assert.equal(store.data.appId, BUNDLE)
            assert.equal(store.data.certificate, distribution.sha1)
            assert.equal(store.data.profileId, 'PROF-IOS_APP_STORE')
            assert.equal(store.data.devices, 0)
            assert.equal(creating('--distribution', 'app-store').data.code, 'credentials_exist')

            assert.equal(creating('--distribution', 'ad-hoc', '--certificate-path', development.file).data.arg, 'certificate-path')
            assert.equal(
                run(['--type', 'profile', '--action', 'create', '--distribution', 'ad-hoc'], { FAKE_APPLE_NO_DEVICES: '1' }).data.code,
                'no_devices',
            )
            const debug = creating('--distribution', 'development')
            assert.equal(debug.code, 0, JSON.stringify(debug.data))
            assert.equal(debug.data.certificate, development.sha1)
            assert.equal(debug.data.devices, 1)

            // With two of a kind, it has to be given.
            run(['--type', 'certificate', '--action', 'create', '--kind', 'distribution'])
            const ambiguous = creating('--distribution', 'ad-hoc')
            assert.equal(ambiguous.data.code, 'missing_arg')
            assert.equal(ambiguous.data.options.length, 2)
            const adhoc = creating('--distribution', 'ad-hoc', '--certificate-path', distribution.file)
            assert.equal(adhoc.code, 0, JSON.stringify(adhoc.data))
            assert.equal(adhoc.data.certificate, distribution.sha1)

            // list gives the certificate of each as Apple has it, also when uno does not keep it, and revoked.
            const signers = (...args) =>
                Object.fromEntries(
                    run(['--type', 'profile', '--action', 'list', ...args]).data.profiles.map((profile) => [
                        profile.distribution,
                        [profile.certificate, profile.certificateId, profile.certificateStatus],
                    ]),
                )
            assert.deepEqual(signers()['app-store'], [distribution.sha1, distribution.certificateId, 'active'])
            run(['--type', 'certificate', '--action', 'remove', '--certificate-path', distribution.file])
            assert.deepEqual(signers()['app-store'], [null, distribution.certificateId, 'active'])
            const state = join(dir, 'apple-profiles.json')
            writeFileSync(
                state,
                JSON.stringify(JSON.parse(readFileSync(state, 'utf8')).filter(({ id }) => id !== distribution.certificateId)),
            )
            assert.deepEqual(signers()['app-store'], [null, distribution.certificateId, 'revoked'])
            assert.deepEqual(signers('--offline')['app-store'], [null, distribution.certificateId, 'revoked'])
            assert.deepEqual(signers()['development'], [development.sha1, development.certificateId, 'active'])

            // And the profile itself, by its UUID: its id, and whether Apple has it, invalid or not at all.
            const profiles = () =>
                Object.fromEntries(
                    run(['--type', 'profile', '--action', 'list']).data.profiles.map((profile) => [
                        profile.distribution,
                        [profile.profileId, profile.profileStatus],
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

            // Without a network, list works, with a warning, and gives what Apple said last.
            const offline = (type) => run(['--type', type, '--action', 'list'], { FAKE_APPLE_UNREACHABLE: '1' })
            const unreachable = offline('profile')
            assert.equal(unreachable.code, 0)
            assert.ok(unreachable.events.some((event) => event.type === 'warn'))
            const adhoc_offline = unreachable.data.profiles.find((profile) => profile.distribution === 'ad-hoc')
            assert.deepEqual([adhoc_offline.profileStatus, adhoc_offline.certificateStatus], ['deleted', 'revoked'])
            assert.equal(offline('certificate').code, 0)
            assert.equal(offline('api-key').code, 0)
        },
    )
})
