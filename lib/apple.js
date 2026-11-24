// Apple, for the iOS builds and for publishing: the App Store Connect API, signing with the
// identity of a .p12 in a keychain of its own, the identities of the keychain, and where uno keeps
// the provisioning profiles of the apps.
//
// The API takes a key the user creates once in App Store Connect (Users and Access →
// Integrations → App Store Connect API): its key id, the issuer id of the team and the .p8
// file, which Apple lets download only once. Each run signs a token with the .p8 locally; the
// key never leaves the machine.
import { randomBytes, sign } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import forge from 'node-forge'
import { CommandError, emit, fail } from './output.js'

const API_ROOT = 'https://api.appstoreconnect.apple.com/v1'
// What uno keeps of Apple, which only the user can read:
//   app-store-connect.json   the key id, the issuer id and the name of its .p8 in keys/
//   keys/                    the .p8 keys of App Store Connect, copied there once Apple takes them
//   identities/              the identities uno creates, as <SHA-1>.p12 with <SHA-1>.password
//   profiles/                the provisioning profiles, as <bundle id>/ios-<distribution>.mobileprovision,
//                            like com.example.app/ios-ad-hoc.mobileprovision
export const APPLE_DIR = path.join(homedir(), '.uno/credentials/apple')
const ASC_KEY_PATH = path.join(APPLE_DIR, 'app-store-connect.json')
const KEYS_DIR = path.join(APPLE_DIR, 'keys')
export const IDENTITIES_DIR = path.join(APPLE_DIR, 'identities')
const PROFILES_DIR = path.join(APPLE_DIR, 'profiles')

// The distributions of an iOS app, as the type of the profile in the API, and the kind of
// identity that signs it: only a development profile takes an Apple Development certificate.
export const DISTRIBUTIONS = {
    development: { profileType: 'IOS_APP_DEVELOPMENT', identity: 'development', devices: true },
    'ad-hoc': { profileType: 'IOS_APP_ADHOC', identity: 'distribution', devices: true },
    'app-store': { profileType: 'IOS_APP_STORE', identity: 'distribution', devices: false },
    enterprise: { profileType: 'IOS_APP_INHOUSE', identity: 'distribution', devices: false },
}
// The type of certificate the API makes for each kind of identity.
export const IDENTITY_KINDS = {
    development: { certificateType: 'DEVELOPMENT', name: 'Apple Development' },
    distribution: { certificateType: 'DISTRIBUTION', name: 'Apple Distribution' },
}
// The intermediate certificate that Apple Development and Distribution certificates are issued
// by. Without it in the keychain their identities are not valid.
const WWDR_URL = 'https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer'

// Runs a tool and resolves with its stdout; a failure fails with its stderr as the output of the
// error. { env } is its
// environment, and { hide } a secret to leave out of the error.
function exec(command, args, { env, hide } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) =>
            reject(new CommandError(`Failed to run ${command}: ${error.message}`)),
        )
        child.on('close', (code) => {
            if (code === 0) return resolve(stdout.trim())
            const output = stderr.trim()
            reject(
                new CommandError(`${command} ${args.join(' ')} failed with exit code ${code}.`, {
                    ...(output ? { output: hide ? output.replaceAll(hide, '…') : output } : {}),
                }),
            )
        })
    })
}

// A token for the API, signed with the .p8 and valid for 20 minutes, the most Apple allows.
export function createToken({ keyId, issuerId, keyPath }) {
    const base64url = (value) => Buffer.from(value).toString('base64url')
    const issued_at = Math.floor(Date.now() / 1000)
    const header = base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))
    const payload = base64url(
        JSON.stringify({
            iss: issuerId,
            iat: issued_at,
            exp: issued_at + 1200,
            aud: 'appstoreconnect-v1',
        }),
    )
    let signature
    try {
        signature = sign('sha256', Buffer.from(`${header}.${payload}`), {
            key: readFileSync(keyPath, 'utf8'),
            dsaEncoding: 'ieee-p1363',
        })
    } catch (error) {
        fail(`The App Store Connect key ${keyPath} is not a valid .p8 key: ${error.message}`, {
            code: 'invalid_key',
        })
    }
    return `${header}.${payload}.${base64url(signature)}`
}

// Calls the API and returns the data of the answer. An error fails with what Apple says about it.
export async function api(token, method, route, data) {
    let response
    try {
        response = await fetch(`${API_ROOT}${route}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: data && JSON.stringify({ data }),
        })
    } catch (error) {
        fail(`Could not reach App Store Connect: ${error.cause?.message ?? error.message}`, {
            code: 'api_failed',
        })
    }
    if (!response.ok) {
        const text = await response.text()
        let detail = text
        try {
            const [first] = JSON.parse(text).errors ?? []
            if (first)
                detail = [first.title?.replace(/\.$/, ''), first.detail].filter(Boolean).join(': ')
        } catch {}
        if (response.status === 401) {
            fail(`App Store Connect did not accept the key: ${detail}`, {
                code: 'invalid_key',
                hint: 'Check the key id, the issuer id and the .p8.',
            })
        }
        fail(`App Store Connect answered ${method} ${route} with ${response.status}: ${detail}`, {
            code: 'api_failed',
            status: response.status,
        })
    }
    return response.status === 204 ? null : (await response.json()).data
}

// The SHA-1 of the code signing identities of a keychain, or of the search list without one.
// valid: only the ones codesign can sign with, whose certificate chain is complete and trusted.
async function identityHashes({ keychain, valid = true } = {}) {
    const args = ['find-identity', ...(valid ? ['-v'] : []), '-p', 'codesigning']
    const output = await exec('security', keychain ? [...args, keychain] : args)
    // find-identity lists the identities of every policy first, then the valid ones.
    const section = valid ? output : output.split(/Valid identities only/)[0]
    return [
        ...new Set([...section.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s/gm)].map(([, hash]) => hash)),
    ]
}

// Apple's intermediate certificate, downloaded into the folder given, a temporary one, each time it
// is needed: the scripts run in isolated machines, where nothing is kept from one run to another.
async function wwdrCertificate(dir) {
    const response = await fetch(WWDR_URL).catch((error) =>
        fail(`Could not download ${WWDR_URL}: ${error.message}`, { code: 'download_failed' }),
    )
    if (!response.ok) {
        fail(`Could not download ${WWDR_URL}: ${response.status}`, { code: 'download_failed' })
    }
    const certificate_path = path.join(dir, 'AppleWWDRCAG3.cer')
    await writeFile(certificate_path, Buffer.from(await response.arrayBuffer()))
    return certificate_path
}

// The password of a .p12: UNO_IDENTITY_PASSWORD, or else the .password file next to it, which
// is where uno keeps the one of the identities it creates; none for a .p12 without one.
export function p12Password(p12_path) {
    if (process.env.UNO_IDENTITY_PASSWORD !== undefined) return process.env.UNO_IDENTITY_PASSWORD
    const password_path = p12_path.replace(/\.p12$/, '.password')
    return existsSync(password_path) ? readFileSync(password_path, 'utf8').trim() : ''
}

// Whether there is a password saved for a .p12, as p12Password looks for it.
export function hasSavedP12Password(p12_path) {
    return (
        process.env.UNO_IDENTITY_PASSWORD !== undefined ||
        existsSync(p12_path.replace(/\.p12$/, '.password'))
    )
}

// Whether a .p12 opens with the password given: true or false, or undefined when it cannot be
// told, like for a .p12 encrypted with AES, which node-forge does not read but security does.
export function p12Opens(p12_path, password) {
    try {
        const der = forge.util.createBuffer(readFileSync(p12_path).toString('binary'))
        forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), password)
        return true
    } catch (error) {
        return /Invalid password/i.test(error.message) ? false : undefined
    }
}

// The keychains of the search list of the user, in order.
async function searchList() {
    const output = await exec('security', ['list-keychains', '-d', 'user'])
    return [...output.matchAll(/"([^"]+)"/g)].map(([, keychain]) => keychain)
}

// Runs task({ keychain, identity }) with the identity of a .p12 in a keychain of its own, made
// for it and deleted after: for machines where the keychains of the user are not there or
// cannot be used, like a build server. The keychain holds Apple's intermediate certificate too,
// so the chain of the identity is complete.
//
// codesign only finds an identity in a keychain of the search list, even with --keychain, so
// the keychain goes first in it while the task runs, and the list is put back after, also on
// Ctrl+C. Two builds of the same user at once would put back each other's list: a server runs
// them one at a time, or as different users.
export async function withP12Identity(p12_path, password, task) {
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-keychain-'))
    const keychain = path.join(work_dir, 'signing.keychain-db')
    const keychain_password = randomBytes(16).toString('hex')
    const secret = { hide: password || undefined }
    try {
        await exec('security', ['create-keychain', '-p', keychain_password, keychain])
        // No timeout, so it does not lock in the middle of a build.
        await exec('security', ['set-keychain-settings', keychain])
        await exec('security', ['unlock-keychain', '-p', keychain_password, keychain])
        await exec(
            'security',
            ['import', p12_path, '-k', keychain, '-P', password, '-T', '/usr/bin/codesign'],
            secret,
        ).catch(() =>
            fail(`Could not open ${p12_path}.`, {
                code: 'signing_failed',
                hint: 'Is its password in UNO_IDENTITY_PASSWORD, or in a .password file next to it?',
            }),
        )
        // Lets codesign use the key without asking, which nobody could answer on a server.
        await exec('security', [
            'set-key-partition-list',
            '-S',
            'apple-tool:,apple:,codesign:',
            '-s',
            '-k',
            keychain_password,
            keychain,
        ])
        await exec('security', ['import', await wwdrCertificate(work_dir), '-k', keychain])

        const [identity] = await identityHashes({ keychain, valid: false })
        if (!identity) fail(`${p12_path} has no code signing identity.`, { code: 'signing_failed' })
        if (!(await identityHashes({ keychain })).includes(identity)) {
            fail(
                `The identity of ${p12_path} is not valid: its certificate expired, was revoked or is not issued by Apple.`,
                { code: 'signing_failed' },
            )
        }
        const keychains = await searchList()
        const restore = () =>
            spawnSync('security', ['list-keychains', '-d', 'user', '-s', ...keychains])
        process.once('SIGINT', restore)
        await exec('security', ['list-keychains', '-d', 'user', '-s', keychain, ...keychains])
        try {
            return await task({ keychain, identity })
        } finally {
            restore()
            process.off('SIGINT', restore)
        }
    } finally {
        await exec('security', ['delete-keychain', keychain]).catch(() => {})
        await rm(work_dir, { recursive: true, force: true })
    }
}

// Where uno keeps the provisioning profile of an app and a distribution, which uno build signs
// with when no --profile is given: profiles/<bundle id>/ios-<distribution>.mobileprovision.
export function profilePath(bundle_id, distribution = 'development') {
    return path.join(PROFILES_DIR, path.basename(bundle_id), `ios-${distribution}.mobileprovision`)
}

// The bundle id of the iOS project of a root, which Xcode writes into the app, from
// PRODUCT_BUNDLE_IDENTIFIER of platforms/ios/App.xcodeproj; undefined when it cannot be read.
export function projectBundleId(root = process.cwd()) {
    const project_path = path.join(root, 'platforms/ios/App.xcodeproj/project.pbxproj')
    if (!existsSync(project_path)) return undefined
    return [
        ...readFileSync(project_path, 'utf8').matchAll(
            /PRODUCT_BUNDLE_IDENTIFIER = "?([^";]+)"?;/g,
        ),
    ]
        .map(([, id]) => id)
        .find((id) => !id.includes('$('))
}

// The key of App Store Connect saved once Apple took it: { keyId, issuerId, keyPath }, or
// undefined when there is none, or its .p8 is gone.
export function savedAscKey() {
    if (!existsSync(ASC_KEY_PATH)) return undefined
    try {
        const { keyId, issuerId, keyFile } = JSON.parse(readFileSync(ASC_KEY_PATH, 'utf8'))
        const keyPath = path.join(KEYS_DIR, path.basename(keyFile))
        return keyId && issuerId && existsSync(keyPath) ? { keyId, issuerId, keyPath } : undefined
    } catch {
        return undefined
    }
}

// Saves a key that Apple took, with a copy of its .p8, so that it is not asked again.
export async function saveAscKey({ keyId, issuerId, keyPath }) {
    const saved = savedAscKey()
    if (saved && saved.keyId === keyId && saved.issuerId === issuerId) return saved
    await mkdir(KEYS_DIR, { recursive: true, mode: 0o700 })
    const keyFile = `AuthKey_${keyId}.p8`
    await writePrivate(path.join(KEYS_DIR, keyFile), readFileSync(keyPath))
    await writePrivate(ASC_KEY_PATH, `${JSON.stringify({ keyId, issuerId, keyFile }, null, 4)}\n`)
    return { keyId, issuerId, keyPath: path.join(KEYS_DIR, keyFile) }
}

// Writes a file only its owner can read: with a .p12 and its password, or a .p8, anyone signs as
// the team.
export async function writePrivate(file, data) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, data, { mode: 0o600 })
    await chmod(file, 0o600)
}

// Thrown by ensureBundleId when Apple has the bundle id for another team.
class BundleIdTaken extends Error {}

// Finds the bundle id in the team, or registers it, named after appName: Apple takes only letters,
// digits and spaces in the name. Bundle ids are unique in all of Apple, so another team may have
// it; then onTaken(bundle_id, message) gives another one to try, and without onTaken it fails.
// Returns { resource, registered, bundleId }, bundleId being the one it ended with.
export async function ensureBundleId(token, bundle_id, { appName, onTaken } = {}) {
    for (let current = bundle_id; ;) {
        const candidates = await api(
            token,
            'GET',
            `/bundleIds?filter[identifier]=${encodeURIComponent(current)}&limit=200`,
        )
        // The filter also matches ids that only start with it.
        const found = candidates.find((candidate) => candidate.attributes.identifier === current)
        if (found) return { resource: found, registered: false, bundleId: current }
        try {
            const resource = await (async () => {
                try {
                    return await api(token, 'POST', '/bundleIds', {
                        type: 'bundleIds',
                        attributes: {
                            identifier: current,
                            name: (appName || current).replace(/[^A-Za-z0-9 ]+/g, ' ').trim(),
                            platform: 'IOS',
                        },
                    })
                } catch (error) {
                    if (/is not available/.test(error.message)) throw new BundleIdTaken()
                    throw error
                }
            })()
            return { resource, registered: true, bundleId: current }
        } catch (error) {
            if (!(error instanceof BundleIdTaken)) throw error
            const message = `${current} is taken in Apple, where bundle ids are unique.`
            if (!onTaken) fail(message, { code: 'bundle_id_taken', hint: 'Pick another one.' })
            current = await onTaken(current, message)
        }
    }
}

// The kind of an identity, development or distribution, by the name of its certificate; undefined
// for another name, like a SHA-1.
export function identityKind(name = '') {
    if (/^(Apple Development|iPhone Developer):/.test(name)) return 'development'
    if (/^(Apple|iPhone) Distribution:/.test(name)) return 'distribution'
    return undefined
}

// The kinds of identity that sign iOS apps; the keychain may also have ones for macOS.
const IOS_IDENTITY = /^(Apple|iPhone) (Development|Developer|Distribution):/

// The valid code signing identities of the keychain that sign iOS apps, as options of the
// --identity of uno build: their names, which codesign takes, or their SHA-1 when two have the
// same name. Looked up once, and only when asked or checked. Without any, it fails: the keychain
// may not exist, be empty or not be readable here.
let identities
export function signingIdentities() {
    if (identities) return identities
    const result = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
        encoding: 'utf8',
    })
    const found = [...(result.stdout ?? '').matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"$/gm)]
        .map(([, hash, name]) => ({ hash, name }))
        .filter(({ name }) => IOS_IDENTITY.test(name))
    // --identity also takes the SHA-1.
    const repeated = (name) => found.filter((identity) => identity.name === name).length > 1
    identities = found.map(({ hash, name }) =>
        repeated(name)
            ? { value: hash, label: name, hint: hash.slice(0, 8) }
            : { value: name, aliases: [hash] },
    )
    if (identities.length === 0) {
        fail('There is no signing identity for iOS in the keychain.', {
            code: 'signing_failed',
            hint: 'Pass a .p12 with --identity-p12, or sign with the team of an account of Xcode with --team.',
        })
    }
    return identities
}

// Registers in the team the iPhones and iPads given, { udid, name }, that it does not have, and returns the ids of
// every enabled iOS device of the team, which a development or ad hoc profile names.
export async function registerDevices(token, devices) {
    const registered = await api(token, 'GET', '/devices?filter[platform]=IOS&limit=200')
    const known = new Set(registered.map((device) => device.attributes.udid.toUpperCase()))
    const ids = registered
        .filter((device) => device.attributes.status === 'ENABLED')
        .map((device) => device.id)
    for (const device of devices) {
        if (known.has(device.udid.toUpperCase())) continue
        const created = await api(token, 'POST', '/devices', {
            type: 'devices',
            attributes: { name: device.name, udid: device.udid, platform: 'IOS' },
        })
        emit('info', { text: `Registered ${device.name} (${device.udid}) in the team` })
        ids.push(created.id)
    }
    return ids
}

// Creates a profile with the API, after deleting the ones of the same name, so that they do not pile up in the team.
// Returns its resource, whose profileContent is the profile in base64.
export async function createProfile(
    token,
    { name, profileType, bundleIdId, certificateId, deviceIds = [] },
) {
    for (const old of await api(
        token,
        'GET',
        `/profiles?filter[name]=${encodeURIComponent(name)}&limit=200`,
    )) {
        // The filter also matches names that only contain it.
        if (old.attributes.name === name) await api(token, 'DELETE', `/profiles/${old.id}`)
    }
    return api(token, 'POST', '/profiles', {
        type: 'profiles',
        attributes: { name, profileType },
        relationships: {
            bundleId: { data: { type: 'bundleIds', id: bundleIdId } },
            certificates: { data: [{ type: 'certificates', id: certificateId }] },
            ...(deviceIds.length > 0
                ? { devices: { data: deviceIds.map((id) => ({ type: 'devices', id })) } }
                : {}),
        },
    })
}
