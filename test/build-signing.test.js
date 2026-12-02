// The signing of the release builds: the questions of uno build, that a build makes no credentials, the calls to App
// Store Connect that make them, with fetch faked, and the keystores of Android, with keytool when the JDK is there.
import { after, afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFlags, resolveArgs } from '../lib/args.js'
import { DISTRIBUTIONS, createProfile, identityKind, registerDevices } from '../lib/apple.js'
import { ARGS } from '../commands/build/args.mjs'
import {
    keystoreAliases,
    keystoreOpens,
    keystorePassword,
    releaseKey,
} from '../commands/build/android/sign.mjs'
import { signingFor } from '../commands/build/ios/credentials.mjs'

const dir = mkdtempSync(join(tmpdir(), 'uno-signing-'))
after(() => rmSync(dir, { recursive: true, force: true }))

// The arguments of uno build for the flags given, with the config of this repository.
function resolve(...flags) {
    const argv = [...flags, '--config', 'package.json']
    return resolveArgs(ARGS, parseFlags(ARGS, { argv, command: 'build' }))
}

describe('the questions of uno build', () => {
    test('an iOS build is in Release unless --configuration debug', () => {
        assert.equal(resolve('--platform', 'ios').configuration, 'release')
        assert.equal(
            resolve('--platform', 'ios', '--configuration', 'debug').configuration,
            'debug',
        )
        assert.throws(() => resolve('--platform', 'android', '--configuration', 'debug'), {
            code: 'arg_not_applicable',
        })
    })

    test('a device build that is not for development is signed by uno, unless Xcode is asked to', () => {
        for (const distribution of ['ad-hoc', 'app-store', 'enterprise']) {
            const flags = ['--platform', 'ios', '--target', 'device', '--distribution', distribution]
            assert.equal(resolve(...flags).signing, 'managed', distribution)
            // --signing team is taken; what may fail after it is the team, by the accounts of Xcode.
            try {
                assert.equal(resolve(...flags, '--signing', 'team').signing, 'team')
            } catch (error) {
                assert.notEqual(error.arg, 'signing', distribution)
            }
        }
    })

    test('an Android release build is signed with the keystore of the project, another, or not at all', () => {
        const release = ['--platform', 'android', '--release']
        assert.equal(resolve(...release).signing, 'project')
        assert.deepEqual(
            [resolve(...release, '--unsigned'), resolve(...release, '--signing', 'unsigned')].map(
                ({ signing, unsigned }) => [signing, unsigned],
            ),
            [
                ['unsigned', true],
                ['unsigned', true],
            ],
        )
        assert.equal(resolve(...release, '--keystore', 'package.json').signing, 'keystore')
        assert.throws(() => resolve(...release, '--signing', 'keystore'), { code: 'missing_arg' })
        assert.throws(() => resolve(...release, '--signing', 'managed'), { code: 'invalid_arg' })
        assert.throws(
            () => resolve(...release, '--signing', 'project', '--keystore', 'package.json'),
            { code: 'arg_not_applicable' },
        )
        assert.throws(() => resolve('--platform', 'android', '--signing', 'project'), {
            code: 'arg_not_applicable',
        })
        assert.throws(
            () => resolve('--platform', 'ios', '--target', 'device', '--signing', 'project'),
            { code: 'invalid_arg' },
        )
    })

    test('an iOS device build may be unsigned too, to sign it later', () => {
        for (const flags of [['--unsigned'], ['--signing', 'unsigned']]) {
            const { signing, unsigned } = resolve('--platform', 'ios', ...flags)
            assert.deepEqual([signing, unsigned], ['unsigned', true], flags.join(' '))
        }
        assert.throws(() => resolve('--platform', 'ios', '--target', 'simulator', '--unsigned'), {
            code: 'arg_not_applicable',
        })
        assert.throws(() => resolve('--platform', 'ios', '--unsigned', '--team', 'T'), {
            code: 'arg_not_applicable',
        })
    })

    test('an Android build is signed, in an APK or an AAB, only when it is a release one', () => {
        assert.deepEqual(
            [
                resolve('--platform', 'android', '--release').format,
                resolve('--platform', 'android').format,
            ],
            ['apk', undefined],
        )
        assert.equal(resolve('--platform', 'android', '--release', '--format', 'aab').format, 'aab')
        assert.throws(() => resolve('--platform', 'android', '--format', 'aab'), {
            code: 'arg_not_applicable',
        })
    })
})

describe('the identities of Apple', () => {
    test('their kind comes from the name of their certificate', () => {
        assert.equal(identityKind('Apple Development: Jo (ABC)'), 'development')
        assert.equal(identityKind('iPhone Developer: Jo (ABC)'), 'development')
        assert.equal(identityKind('Apple Distribution: Jo (ABC)'), 'distribution')
        assert.equal(identityKind('iPhone Distribution: Jo (ABC)'), 'distribution')
        assert.equal(identityKind('0123456789ABCDEF0123456789ABCDEF01234567'), undefined)
    })

    test('only a development profile takes an Apple Development identity', () => {
        assert.deepEqual(
            Object.fromEntries(
                Object.entries(DISTRIBUTIONS).map(([name, d]) => [name, d.identity]),
            ),
            {
                'app-development': 'development',
                'ad-hoc': 'distribution',
                'app-store': 'distribution',
                enterprise: 'distribution',
            },
        )
    })
})

describe('the calls to App Store Connect', () => {
    const real_fetch = globalThis.fetch
    afterEach(() => (globalThis.fetch = real_fetch))

    // Fakes fetch with answers by "METHOD route", and records the requests.
    function fakeApple(answers) {
        const requests = []
        globalThis.fetch = async (url, { method, body }) => {
            const route = url.replace('https://api.appstoreconnect.apple.com/v1', '')
            requests.push({ method, route, data: body && JSON.parse(body).data })
            const key = `${method} ${route.split('?')[0]}`
            const data = typeof answers[key] === 'function' ? answers[key]() : answers[key]
            if (data === undefined) return new Response(null, { status: 204 })
            return new Response(JSON.stringify({ data }), { status: 200 })
        }
        return requests
    }

    test('registerDevices registers only the devices the team lacks, and returns every enabled one', async () => {
        const requests = fakeApple({
            'GET /devices': [
                { id: 'D1', attributes: { udid: 'aaaa', status: 'ENABLED' } },
                { id: 'D2', attributes: { udid: 'BBBB', status: 'DISABLED' } },
            ],
            'POST /devices': { id: 'D3', attributes: { udid: 'CCCC' } },
        })
        const ids = await registerDevices('token', [
            { udid: 'AAAA', name: 'Known' },
            { udid: 'CCCC', name: 'New' },
        ])
        assert.deepEqual(ids, ['D1', 'D3'])
        const posted = requests.filter((request) => request.method === 'POST')
        assert.deepEqual(
            posted.map((request) => request.data.attributes.udid),
            ['CCCC'],
        )
    })

    test('createProfile deletes the profiles of the same name, and names the devices it is for', async () => {
        const requests = fakeApple({
            'GET /profiles': [
                { id: 'P1', attributes: { name: 'uno com.example.app ad-hoc' } },
                { id: 'P2', attributes: { name: 'uno com.example.app ad-hoc 2' } },
            ],
            'POST /profiles': { id: 'P3', attributes: { profileContent: '' } },
        })
        await createProfile('token', {
            name: 'uno com.example.app ad-hoc',
            profileType: 'IOS_APP_ADHOC',
            bundleIdId: 'B1',
            certificateId: 'C1',
            deviceIds: ['D1', 'D3'],
        })
        assert.deepEqual(
            requests
                .filter((request) => request.method === 'DELETE')
                .map((request) => request.route),
            ['/profiles/P1'],
        )
        const { data } = requests.find((request) => request.method === 'POST')
        assert.equal(data.attributes.profileType, 'IOS_APP_ADHOC')
        assert.deepEqual(data.relationships.devices.data, [
            { type: 'devices', id: 'D1' },
            { type: 'devices', id: 'D3' },
        ])
        assert.deepEqual(data.relationships.certificates.data, [{ type: 'certificates', id: 'C1' }])
    })
})

const has_keytool = spawnSync('keytool', ['-help']).status === 0

describe('the keystores of Android', { skip: !has_keytool && 'keytool is not installed' }, () => {
    const keystore = join(dir, 'release.jks')
    spawnSync('keytool', [
        '-genkeypair',
        '-keystore',
        keystore,
        '-storetype',
        'PKCS12',
        '-alias',
        'release',
        '-keyalg',
        'RSA',
        '-keysize',
        '2048',
        '-validity',
        '10',
        '-dname',
        'CN=test',
        '-storepass',
        'secret12',
        '-keypass',
        'secret12',
    ])

    test('the password is UNO_KEYSTORE_PASSWORD, or the .password file next to the keystore', () => {
        const saved = process.env.UNO_KEYSTORE_PASSWORD
        delete process.env.UNO_KEYSTORE_PASSWORD
        try {
            assert.equal(keystorePassword(keystore), undefined)
            writeFileSync(join(dir, 'release.password'), 'secret12\n')
            assert.equal(keystorePassword(keystore), 'secret12')
            process.env.UNO_KEYSTORE_PASSWORD = 'other'
            assert.equal(keystorePassword(keystore), 'other')
        } finally {
            if (saved === undefined) delete process.env.UNO_KEYSTORE_PASSWORD
            else process.env.UNO_KEYSTORE_PASSWORD = saved
        }
    })

    test('it opens only with its password, and lists its keys', async () => {
        assert.equal(keystoreOpens(keystore, 'secret12'), true)
        assert.equal(keystoreOpens(keystore, 'wrong'), false)
        assert.deepEqual(await keystoreAliases(keystore, 'secret12'), ['release'])
        await assert.rejects(keystoreAliases(keystore, 'wrong'), { code: 'signing_failed' })
    })
})

describe('a build makes no credentials', () => {
    test('an iOS build without a profile kept for the app fails with what to give', async () => {
        await assert.rejects(
            signingFor(
                { distribution: 'ad-hoc', managed: true },
                'com.example.uno-no-profile',
                dir,
                () => 'uno-test-project-without-profile',
            ),
            { code: 'missing_credentials' },
        )
    })

    test('an Android release build of a project without an upload key fails with what to do', async () => {
        await assert.rejects(releaseKey({}, 'uno-test-project-without-key'), {
            code: 'missing_credentials',
        })
    })
})
