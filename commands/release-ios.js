// Signs the iOS app into an .ipa with credentials managed through the App Store Connect API, then uploads it.
//
// Usage: ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_PATH=AuthKey_….p8 node runtime/scripts/builds/release-ios.mjs sign <build-number>
//        ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_PATH=AuthKey_….p8 node runtime/scripts/builds/release-ios.mjs upload
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { randomBytes, sign } from 'node:crypto'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPOSITORY_ROOT = resolve(SCRIPT_DIR, '../../..')
const PROJECT = join(REPOSITORY_ROOT, 'platforms/ios/uno-runtime.xcodeproj')
const SCHEME = 'uno-runtime'
const TEAM_ID = '45YS5T7MMZ'
const BUNDLE_ID = 'uno.three-brawlers'
const APP_NAME = 'Three Brawlers'
const PROFILE_NAME = `${BUNDLE_ID} App Store`
const API_ROOT = 'https://api.appstoreconnect.apple.com/v1'

// The distribution key and certificate are created once and reused; this directory is git-ignored.
const SIGNING_DIR = join(REPOSITORY_ROOT, '.deriveddata/signing')
const KEY_PATH = join(SIGNING_DIR, 'distribution.key')
const CERTIFICATE_PATH = join(SIGNING_DIR, 'distribution.pem')
const CERTIFICATE_ID_PATH = join(SIGNING_DIR, 'distribution.id')
const KEYCHAIN_PATH = join(SIGNING_DIR, 'release.keychain-db')
const RELEASE_DIR = join(REPOSITORY_ROOT, '.deriveddata/release')
const ARCHIVE_PATH = join(RELEASE_DIR, `${SCHEME}.xcarchive`)
const EXPORT_OPTIONS_PATH = join(RELEASE_DIR, 'ExportOptions.plist')
const IPA_PATH = join(RELEASE_DIR, `${SCHEME}.ipa`)
const USAGE =
    'Usage: ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_PATH=AuthKey_….p8 node runtime/scripts/builds/release-ios.mjs sign <build-number> | upload'
const PROFILES_DIR = join(homedir(), 'Library/Developer/Xcode/UserData/Provisioning Profiles')

function run(command, args, stdio = 'pipe') {
    const result = spawnSync(command, args, { cwd: REPOSITORY_ROOT, encoding: 'utf8', stdio })
    if (result.error) {
        throw result.error
    }
    if (result.status !== 0) {
        throw new Error(`${command} exited with status ${result.status}\n${result.stderr ?? ''}`)
    }
    return result.stdout
}

function base64url(value) {
    return Buffer.from(value).toString('base64url')
}

function createToken({ key_id, issuer_id, private_key }) {
    const issued_at = Math.floor(Date.now() / 1000)
    const header = base64url(JSON.stringify({ alg: 'ES256', kid: key_id, typ: 'JWT' }))
    const payload = base64url(
        JSON.stringify({
            iss: issuer_id,
            iat: issued_at,
            exp: issued_at + 1200,
            aud: 'appstoreconnect-v1',
        }),
    )
    const signature = sign('sha256', Buffer.from(`${header}.${payload}`), {
        key: private_key,
        dsaEncoding: 'ieee-p1363',
    })
    return `${header}.${payload}.${base64url(signature)}`
}

async function api(token, method, path, data) {
    const response = await fetch(`${API_ROOT}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: data && JSON.stringify({ data }),
    })
    if (!response.ok) {
        throw new Error(
            `${method} ${path} failed with ${response.status}\n${await response.text()}`,
        )
    }
    return response.status === 204 ? null : (await response.json()).data
}

async function ensureBundleId(token) {
    const bundle_ids = await api(token, 'GET', `/bundleIds?filter[identifier]=${BUNDLE_ID}`)
    const bundle_id = bundle_ids.find((candidate) => candidate.attributes.identifier === BUNDLE_ID)
    if (bundle_id) {
        return bundle_id.id
    }
    const created = await api(token, 'POST', '/bundleIds', {
        type: 'bundleIds',
        attributes: { identifier: BUNDLE_ID, name: APP_NAME, platform: 'IOS' },
    })
    return created.id
}

async function ensureCertificate(token) {
    if (existsSync(CERTIFICATE_ID_PATH)) {
        return (await readFile(CERTIFICATE_ID_PATH, 'utf8')).trim()
    }
    run('/usr/bin/openssl', ['genrsa', '-out', KEY_PATH, '2048'])
    const csr = run('/usr/bin/openssl', [
        'req',
        '-new',
        '-key',
        KEY_PATH,
        '-subj',
        `/CN=${APP_NAME}`,
    ])
    const certificate = await api(token, 'POST', '/certificates', {
        type: 'certificates',
        attributes: { certificateType: 'DISTRIBUTION', csrContent: csr },
    })
    const body = certificate.attributes.certificateContent.match(/.{1,64}/g).join('\n')
    await writeFile(
        CERTIFICATE_PATH,
        `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`,
    )
    await writeFile(CERTIFICATE_ID_PATH, certificate.id)
    return certificate.id
}

// A fresh profile on every release, so it always carries the current certificate.
async function createProfile(token, bundle_id, certificate_id) {
    for (const profile of await api(
        token,
        'GET',
        `/profiles?filter[name]=${encodeURIComponent(PROFILE_NAME)}`,
    )) {
        await api(token, 'DELETE', `/profiles/${profile.id}`)
    }
    const profile = await api(token, 'POST', '/profiles', {
        type: 'profiles',
        attributes: { name: PROFILE_NAME, profileType: 'IOS_APP_STORE' },
        relationships: {
            bundleId: { data: { type: 'bundleIds', id: bundle_id } },
            certificates: { data: [{ type: 'certificates', id: certificate_id }] },
        },
    })
    await mkdir(PROFILES_DIR, { recursive: true })
    await writeFile(
        join(PROFILES_DIR, `${profile.attributes.uuid}.mobileprovision`),
        Buffer.from(profile.attributes.profileContent, 'base64'),
    )
    return profile.attributes.uuid
}

// A temporary keychain holding only the distribution identity, added to the search list while the build runs.
function openKeychain() {
    const password = randomBytes(16).toString('hex')
    const p12_path = join(SIGNING_DIR, 'distribution.p12')
    run('/usr/bin/openssl', [
        'pkcs12',
        '-export',
        '-inkey',
        KEY_PATH,
        '-in',
        CERTIFICATE_PATH,
        '-out',
        p12_path,
        '-passout',
        `pass:${password}`,
    ])
    run('security', ['create-keychain', '-p', password, KEYCHAIN_PATH])
    run('security', ['set-keychain-settings', KEYCHAIN_PATH])
    run('security', ['unlock-keychain', '-p', password, KEYCHAIN_PATH])
    run('security', [
        'import',
        p12_path,
        '-k',
        KEYCHAIN_PATH,
        '-P',
        password,
        '-T',
        '/usr/bin/codesign',
    ])
    run('security', [
        'set-key-partition-list',
        '-S',
        'apple-tool:,apple:,codesign:',
        '-s',
        '-k',
        password,
        KEYCHAIN_PATH,
    ])
    const keychains = run('security', ['list-keychains', '-d', 'user'])
        .match(/"[^"]+"/g)
        .map((keychain) => keychain.slice(1, -1))
    run('security', ['list-keychains', '-d', 'user', '-s', KEYCHAIN_PATH, ...keychains])
    return async () => {
        run('security', ['list-keychains', '-d', 'user', '-s', ...keychains])
        run('security', ['delete-keychain', KEYCHAIN_PATH])
        await rm(p12_path)
    }
}

async function writeExportOptions(profile_uuid) {
    const options = {
        method: 'app-store-connect',
        destination: 'export',
        teamID: TEAM_ID,
        signingStyle: 'manual',
        signingCertificate: 'Apple Distribution',
        provisioningProfiles: { [BUNDLE_ID]: profile_uuid },
        manageAppVersionAndBuildNumber: false,
    }
    await writeFile(EXPORT_OPTIONS_PATH, JSON.stringify(options))
    run('plutil', ['-convert', 'xml1', EXPORT_OPTIONS_PATH])
}

async function signApp({ key_id, issuer_id, key_path }, build_number) {
    const token = createToken({ key_id, issuer_id, private_key: await readFile(key_path, 'utf8') })
    await mkdir(SIGNING_DIR, { recursive: true })
    await rm(RELEASE_DIR, { recursive: true, force: true })
    await mkdir(RELEASE_DIR, { recursive: true })

    const bundle_id = await ensureBundleId(token)
    const certificate_id = await ensureCertificate(token)
    const profile_uuid = await createProfile(token, bundle_id, certificate_id)
    await writeExportOptions(profile_uuid)

    const closeKeychain = openKeychain()
    try {
        run(
            'xcodebuild',
            [
                '-project',
                PROJECT,
                '-scheme',
                SCHEME,
                '-configuration',
                'Release',
                '-destination',
                'generic/platform=iOS',
                '-archivePath',
                ARCHIVE_PATH,
                'CODE_SIGN_STYLE=Manual',
                `DEVELOPMENT_TEAM=${TEAM_ID}`,
                'CODE_SIGN_IDENTITY=Apple Distribution',
                `PROVISIONING_PROFILE_SPECIFIER=${profile_uuid}`,
                `CURRENT_PROJECT_VERSION=${build_number}`,
                `OTHER_CODE_SIGN_FLAGS=--keychain ${KEYCHAIN_PATH}`,
                'archive',
            ],
            'inherit',
        )
        run(
            'xcodebuild',
            [
                '-exportArchive',
                '-archivePath',
                ARCHIVE_PATH,
                '-exportOptionsPlist',
                EXPORT_OPTIONS_PATH,
                '-exportPath',
                RELEASE_DIR,
            ],
            'inherit',
        )
    } finally {
        await closeKeychain()
    }
}

function uploadApp({ key_id, issuer_id, key_path }) {
    run(
        'xcrun',
        [
            'altool',
            '--upload-package',
            IPA_PATH,
            '--api-key',
            key_id,
            '--api-issuer',
            issuer_id,
            '--p8-file-path',
            resolve(key_path),
        ],
        'inherit',
    )
}

async function main() {
    const [command, build_number] = process.argv.slice(2)
    const { ASC_KEY_ID: key_id, ASC_ISSUER_ID: issuer_id, ASC_KEY_PATH: key_path } = process.env
    const credentials = { key_id, issuer_id, key_path }
    if (!key_id || !issuer_id || !key_path) {
        throw new Error(USAGE)
    }
    if (command === 'sign' && build_number) {
        await signApp(credentials, build_number)
    } else if (command === 'upload') {
        uploadApp(credentials)
    } else {
        throw new Error(USAGE)
    }
}

await main()
