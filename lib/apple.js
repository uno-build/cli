// Apple services for iOS and macOS builds and publishing. The App Store Connect API, signing with the
// identity of a .p12 in a keychain of its own, the identities of the keychain, and where uno keeps
// the provisioning profiles of the apps.
//
// The API takes a key the user creates once in App Store Connect (Users and Access →
// Integrations → App Store Connect API → Team Keys): its key id, the issuer id of the team and the .p8
// file, which Apple lets download only once. Each run signs a token with the .p8 locally; the
// key never leaves the machine. uno credentials keeps them (see commands/credentials/ios/api-key.mjs).
import { randomBytes, sign } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import forge from 'node-forge'
import { latestBuild } from './builds.js'
import { writePrivate } from './credentials.js'
import { CommandError, emit, fail } from './output.js'

export { writePrivate }

const API_ROOT = 'https://api.appstoreconnect.apple.com/v1'
export const DEVELOPER_ACCOUNT_URL = 'https://developer.apple.com/account/'
// The certificates of the team in developer.apple.com, where they are revoked: uno only removes the ones it keeps.
export const CERTIFICATES_URL = DEVELOPER_ACCOUNT_URL + 'resources/certificates'
// The page of a certificate of the team, by its id in Apple.
export const certificateUrl = (id) => `${CERTIFICATES_URL}/download/${encodeURIComponent(id)}`
// The page of a provisioning profile of the team, by its id in Apple.
export const profileUrl = (id) =>
    `https://developer.apple.com/account/resources/profiles/review/${encodeURIComponent(id)}`

// The distributions of an iOS app, as the type of the profile in the API, and the kind of
// identity that signs it: only a development profile takes an Apple Development certificate.
export const DISTRIBUTIONS = {
    'app-development': { profileType: 'IOS_APP_DEVELOPMENT', identity: 'development', devices: true },
    'ad-hoc': { profileType: 'IOS_APP_ADHOC', identity: 'distribution', devices: true },
    'app-store': { profileType: 'IOS_APP_STORE', identity: 'distribution', devices: false },
    enterprise: { profileType: 'IOS_APP_INHOUSE', identity: 'distribution', devices: false },
}
// Only identities Uno can issue through the API have a certificateType.
export const IDENTITY_KINDS = {
    development: { certificateType: 'DEVELOPMENT', name: 'Apple Development' },
    distribution: { certificateType: 'DISTRIBUTION', name: 'Apple Distribution' },
    'mac-installer': { certificateType: 'MAC_INSTALLER_DISTRIBUTION', name: 'Mac Installer Distribution' },
    'mac-application': { name: 'Mac App Distribution' },
    'developer-id': { name: 'Developer ID Application' },
}
// Send password-bearing security commands over stdin. No shell is involved, but security's
// interactive parser treats quotes, backslashes and newlines specially.
function privateSecurity(args) {
    if (args.some((arg) => /[\r\n\0]/.test(arg)))
        fail('Invalid newline or NUL in a keychain argument.', { code: 'signing_failed' })
    const line = args.map((arg) => `"${arg.replace(/["\\]/g, '\\$&')}"`).join(' ')
    return exec('security', ['-i'], line + '\n')
}

function exec(command, args, input) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
        if (input) {
            child.stdin.on('error', () => reject(new CommandError('Could not send the keychain command.')))
            child.stdin.end(input)
        }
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
                    ...(output && !input ? { output } : {}),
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
    return (await apiDocument(token, method, route, data))?.data ?? null
}

// Calls the API and returns the whole answer, { data, included, links }, for a route that includes
// the resources that the data refers to, like the version of a build; null when it has no body.
// Each call is an info event, with what it asked, what Apple answered and how long it took.
export async function apiDocument(token, method, route, data) {
    let response
    const started = Date.now()
    try {
        response = await fetch(`${API_ROOT}${route}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: data && JSON.stringify({ data }),
        })
    } catch (error) {
        fail(`Could not reach App Store Connect: ${error.cause?.message ?? error.message}`, {
            code: 'api_failed',
            method,
            route,
        })
    }
    emit('info', {
        text: `App Store Connect: ${method} ${route} → ${`${response.status} ${response.statusText}`.trim()}, ${Date.now() - started} ms`,
    })
    if (!response.ok) {
        const text = await response.text()
        let detail = text
        try {
            const [first] = JSON.parse(text).errors ?? []
            if (first)
                detail = [first.title?.replace(/\.$/, ''), first.detail].filter(Boolean).join(': ')
        } catch { }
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
    return response.status === 204 ? null : await response.json()
}

// Installer certificates use the basic policy. Other signing identities use the code signing policy.
async function identityHashes({ keychain, valid = true, installer = false }) {
    const args = ['find-identity', ...(valid ? ['-v'] : [])]
    if (!installer) args.push('-p', 'codesigning')
    const output = await exec('security', keychain ? [...args, keychain] : args)
    // find-identity lists the identities of every policy first, then the valid ones.
    const section = valid ? output : output.split(/Valid identities only/)[0]
    return [
        ...new Set([...section.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s/gm)].map(([, hash]) => hash)),
    ]
}

// Apple's intermediate certificate, downloaded into the folder given, a temporary one, each time it
// is needed: the scripts run in isolated machines, where nothing is kept from one run to another.
async function intermediateCertificate(dir, name) {
    const url = `https://www.apple.com/certificateauthority/${name}`
    const response = await fetch(url).catch((error) =>
        fail(`Could not download ${url}: ${error.message}`, { code: 'download_failed' }),
    )
    if (!response.ok) {
        fail(`Could not download ${url}: ${response.status}`, { code: 'download_failed' })
    }
    const certificate_path = path.join(dir, name)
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
export async function withP12Identity(p12_path, password, task, { kind, sha1 } = {}) {
    const installer = kind === 'mac-installer'
    const tool = installer ? '/usr/bin/productbuild' : '/usr/bin/codesign'
    const keychains = installer ? [] : await searchList()
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-keychain-'))
    const keychain = path.join(work_dir, 'signing.keychain-db')
    const keychain_password = randomBytes(16).toString('hex')
    const restore = () => {
        if (!installer) spawnSync('security', ['list-keychains', '-d', 'user', '-s', ...keychains])
    }
    // recordBuild exits synchronously on cancellation, before async finally blocks can run.
    const cleanup = () => {
        restore()
        spawnSync('security', ['delete-keychain', keychain])
        rmSync(work_dir, { recursive: true, force: true })
    }
    process.once('exit', cleanup)
    try {
        await privateSecurity(['create-keychain', '-p', keychain_password, keychain])
        // No timeout, so it does not lock in the middle of a build.
        await exec('security', ['set-keychain-settings', keychain])
        await privateSecurity(['unlock-keychain', '-p', keychain_password, keychain])
        // security knows a .p12 by its extension, which the ones uno keeps do not have (see
        // lib/credentials.js), so it takes a copy named identity.p12. With -f pkcs12 instead, it
        // imports the chain of Apple too, and the intermediate certificate below is then there twice.
        const p12_copy = path.join(work_dir, 'identity.p12')
        await copyFile(p12_path, p12_copy)
        const importing = ['import', p12_copy, '-k', keychain, '-P', password, '-T', tool]
        // The interactive parser drops empty arguments. A blank password contains no secret.
        await (password ? privateSecurity(importing) : exec('security', importing)).catch(() =>
            fail(`Could not open ${p12_path}.`, {
                code: 'signing_failed',
                hint: 'Is its password in UNO_IDENTITY_PASSWORD, or in a .password file next to it?',
            }),
        )
        // Let Apple signing tools use the key without a password prompt.
        await privateSecurity([
            'set-key-partition-list',
            '-S',
            'apple-tool:,apple:,codesign:',
            '-s',
            '-k',
            keychain_password,
            keychain,
        ])
        const policy = { keychain, installer }
        const [identity] = await identityHashes({ ...policy, valid: false })
        if (!identity || (sha1 && sha1 !== identity))
            fail(`The expected signing identity is missing from ${p12_path}.`, { code: 'signing_failed' })
        // A .p12 exported with its chain needs no download.
        const intermediates = kind === 'developer-id'
            ? ['DeveloperIDG2CA.cer', 'DeveloperIDCA.cer']
            : ['AppleWWDRCAG3.cer']
        let valid = await identityHashes(policy)
        for (const name of intermediates) {
            if (valid.includes(identity)) break
            const file = await intermediateCertificate(work_dir, name)
            await exec('security', ['import', file, '-k', keychain]).catch((error) => {
                if (!/already exists/i.test(error.details?.output ?? '')) throw error
            })
            valid = await identityHashes(policy)
        }
        if (!valid.includes(identity))
            fail(`The signing identity of ${p12_path} is not valid. Check its expiration, revocation and trust chain.`, {
                code: 'signing_failed',
            })
        // productbuild can use an isolated keychain directly.
        if (installer) return await task({ keychain, identity })
        process.once('SIGINT', restore)
        try {
            await exec('security', ['list-keychains', '-d', 'user', '-s', keychain, ...keychains])
            return await task({ keychain, identity })
        } finally {
            restore()
            process.off('SIGINT', restore)
        }
    } finally {
        await exec('security', ['delete-keychain', keychain]).catch(() => { })
        await rm(work_dir, { recursive: true, force: true })
        process.off('exit', cleanup)
    }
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

// The .ipa of the newest build for the App Store of the history of the project of a root (see lib/builds.js), or
// undefined when it has none.
export function projectIpa(root = process.cwd()) {
    return latestBuild(root, 'ipa', (build) => build.platform === 'ios' && build.distribution === 'app-store')?.ipa
}

// Thrown by ensureBundleId when Apple has the bundle id for another team.
class BundleIdTaken extends Error { }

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

// The signing role of an Apple certificate, identified by its common name.
export function identityKind(name = '') {
    if (/^(3rd Party Mac Developer Installer|Mac Installer Distribution):/.test(name)) return 'mac-installer'
    if (/^(3rd Party Mac Developer Application|Mac App Distribution):/.test(name)) return 'mac-application'
    if (name.startsWith('Developer ID Application:')) return 'developer-id'
    if (/^(Apple Development|iPhone Developer):/.test(name)) return 'development'
    if (/^(Apple|iPhone) Distribution:/.test(name)) return 'distribution'
    return undefined
}

// Installer identities use the basic policy, not the code signing policy.
export function keychainIdentities(policy = ['-p', 'codesigning']) {
    const result = spawnSync('security', ['find-identity', '-v', ...policy], {
        encoding: 'utf8',
    })
    return [...(result.stdout ?? '').matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"$/gm)]
        .map(([, hash, name]) => ({ hash, name }))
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
    const found = keychainIdentities().filter(({ name }) => IOS_IDENTITY.test(name))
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
