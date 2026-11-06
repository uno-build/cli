// The credentials of Apple: the App Store Connect API, the signing identities it creates, and
// signing with an identity from a .p12. Used by "uno credentials" and "uno build".
//
// The API takes a key the user creates once in App Store Connect (Users and Access →
// Integrations → App Store Connect API): its key id, the issuer id of the team and the .p8
// file, which Apple lets download only once. Each run signs a token with the .p8 locally; the
// key never leaves the machine. The ids and a copy of the .p8 are saved once Apple takes them,
// so they are asked only once.
//
// Everything is kept in ~/.uno/credentials/apple, which only the user can read:
//   app-store-connect.json   the key id, the issuer id and the name of its .p8 in keys/
//   keys/                    the .p8 keys of App Store Connect, copied there when saved
//   identities/              the identities uno creates, as <SHA-1>.p12 with <SHA-1>.password
//   profiles/                the provisioning profiles, as <bundle id>/<type>.mobileprovision,
//                            like com.example.app/ios-development.mobileprovision
//   certificates/            the public certificates of Apple, like its intermediate one;
//                            never one of ours, which go with their key in identities/
import { createHash, randomBytes, sign } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fail } from '../../lib/args.js'

const API_ROOT = 'https://api.appstoreconnect.apple.com/v1'
const CREDENTIALS_DIR = path.join(homedir(), '.uno/credentials')
export const APPLE_DIR = path.join(CREDENTIALS_DIR, 'apple')
const CREDENTIALS_PATH = path.join(APPLE_DIR, 'app-store-connect.json')
const KEYS_DIR = path.join(APPLE_DIR, 'keys')
// Where the identities uno creates are kept as .p12 files, to take them to another machine.
export const IDENTITIES_DIR = path.join(APPLE_DIR, 'identities')
const WWDR_PATH = path.join(APPLE_DIR, 'certificates/AppleWWDRCAG3.cer')
const PROFILES_DIR = path.join(APPLE_DIR, 'profiles')
// What each type of identity is called, and the type of certificate the API makes for it.
export const IDENTITY_TYPES = {
    development: { name: 'Apple Development', certificateType: 'DEVELOPMENT' },
    distribution: { name: 'Apple Distribution', certificateType: 'DISTRIBUTION' },
}
// The intermediate certificate that Apple Development and Distribution certificates are issued
// by. Without it in the keychain their identities are not valid.
const WWDR_URL = 'https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer'
// The ones of macOS, so the tools are the ones Apple ships, whatever is first in PATH: the
// .p12 of an OpenSSL 3 from Homebrew is encrypted in a way security import does not read.
const OPENSSL = '/usr/bin/openssl'

// Runs a tool and resolves with its stdout; a failure fails with its stderr. { env } is its
// environment, and { hide } a secret to leave out of the error.
function exec(command, args, { env, hide } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) =>
            reject(new Error(`Failed to run ${command}: ${error.message}`)),
        )
        child.on('close', (code) => {
            if (code === 0) return resolve(stdout.trim())
            const output = stderr.trim() ? `\n${stderr.trim()}` : ''
            reject(
                new Error(`${command} ${args.join(' ')} failed with exit code ${code}.${output}`),
            )
        })
    }).catch((error) => fail(hide ? error.message.replaceAll(hide, '…') : error.message))
}

// A path as typed in a question, where the shell did not expand ~/.
export function expandHome(file) {
    return path.resolve(file.replace(/^~(?=\/|$)/, homedir()))
}

// The saved key of App Store Connect, { keyId, issuerId, keyPath }, or undefined. The file holds
// the name of its .p8 in keys/, not a path, so the folder can be copied to another machine,
// whatever its home is.
export function savedCredentials() {
    if (!existsSync(CREDENTIALS_PATH)) return undefined
    try {
        const { keyId, issuerId, keyFile } = JSON.parse(readFileSync(CREDENTIALS_PATH, 'utf8'))
        if (!keyId || !issuerId || !keyFile) return undefined
        // Only a name: a path in it cannot point out of keys/.
        const keyPath = path.join(KEYS_DIR, path.basename(keyFile))
        // Without its .p8 the key is of no use, and is asked again.
        return existsSync(keyPath) ? { keyId, issuerId, keyPath } : undefined
    } catch {
        return undefined
    }
}

// The key of App Store Connect in the secret folder of the project, where the docs say to keep
// the .p8: the newest .p8 in it, and the key id in its name, AuthKey_<key id>.p8 as Apple names
// it, unless it was renamed. Returns { keyPath, keyId }, keyId undefined if it was; or
// undefined without a .p8.
export function findKey(dir = path.resolve('secret')) {
    if (!existsSync(dir)) return undefined
    const [keyPath] = readdirSync(dir)
        .filter((file) => file.endsWith('.p8'))
        .map((file) => path.join(dir, file))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    if (!keyPath) return undefined
    const keyId = path.basename(keyPath).match(/^AuthKey_([A-Z0-9]{10})\.p8$/)?.[1]
    return { keyPath, keyId }
}

// The key to offer: the saved one, or else the .p8 in ./secret (see findKey), or else the one in
// ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH, the variables release-ios.js reads too.
export function defaultCredentials() {
    const saved = savedCredentials()
    if (saved) return saved
    const found = findKey()
    return {
        keyId: found?.keyId ?? process.env.ASC_KEY_ID,
        issuerId: process.env.ASC_ISSUER_ID,
        // As typed, relative to the project: it is saved as an absolute path.
        keyPath: found ? path.relative(process.cwd(), found.keyPath) : process.env.ASC_KEY_PATH,
    }
}

// Whether Apple takes a key: a call that only reads, the first of the certificates of the team,
// which also needs the access to certificates that creating identities does.
export async function checkCredentials(credentials) {
    try {
        await api(createToken(credentials), 'GET', '/certificates?limit=1')
        return true
    } catch {
        return false
    }
}

// Makes a directory of ~/.uno/credentials, and the ones above it up to there, readable only by
// the user.
async function credentialsDir(dir) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    for (let parent = dir; parent.startsWith(CREDENTIALS_DIR); parent = path.dirname(parent)) {
        await chmod(parent, 0o700)
    }
    return dir
}

// Saves the key of App Store Connect, with a copy of its .p8 in keys/, so it keeps working
// when the project it came from, or its secret folder, is gone. Returns the saved key, with
// copied true when the .p8 was copied now, false when it was already there.
export async function saveCredentials({ keyId, issuerId, keyPath }) {
    const key_file = `AuthKey_${keyId}.p8`
    const key_path = path.join(await credentialsDir(KEYS_DIR), key_file)
    const copied = expandHome(keyPath) !== key_path
    if (copied) await writeFile(key_path, await readFile(expandHome(keyPath)), { mode: 0o600 })
    const saved = { keyId, issuerId, keyFile: key_file }
    await writeFile(CREDENTIALS_PATH, `${JSON.stringify(saved, null, 4)}\n`, { mode: 0o600 })
    return { keyId, issuerId, keyPath: key_path, copied }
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
            key: readFileSync(expandHome(keyPath), 'utf8'),
            dsaEncoding: 'ieee-p1363',
        })
    } catch (error) {
        fail(`The App Store Connect key ${keyPath} is not a valid .p8 key: ${error.message}`)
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
        fail(`Could not reach App Store Connect: ${error.cause?.message ?? error.message}`)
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
            fail(
                `App Store Connect did not accept the key: ${detail}\nCheck the key id, the issuer id and the .p8.`,
            )
        }
        fail(`App Store Connect answered ${method} ${route} with ${response.status}: ${detail}`)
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

// Apple's intermediate certificate, downloaded once into ~/.uno/certificates.
async function wwdrCertificate() {
    if (existsSync(WWDR_PATH)) return WWDR_PATH
    const response = await fetch(WWDR_URL).catch((error) =>
        fail(`Could not download ${WWDR_URL}: ${error.message}`),
    )
    if (!response.ok) fail(`Could not download ${WWDR_URL}: ${response.status}`)
    await credentialsDir(path.dirname(WWDR_PATH))
    await writeFile(WWDR_PATH, Buffer.from(await response.arrayBuffer()))
    return WWDR_PATH
}

// The password of a .p12: UNO_IDENTITY_PASSWORD, or else the .password file next to it, which
// is where uno keeps the one of the identities it creates; none for a .p12 without one.
export function p12Password(p12_path) {
    if (process.env.UNO_IDENTITY_PASSWORD !== undefined) return process.env.UNO_IDENTITY_PASSWORD
    const password_path = p12_path.replace(/\.p12$/, '.password')
    return existsSync(password_path) ? readFileSync(password_path, 'utf8').trim() : ''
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
            fail(
                `Could not open ${p12_path}: is its password in UNO_IDENTITY_PASSWORD, or in a .password file next to it?`,
            ),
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
        await exec('security', ['import', await wwdrCertificate(), '-k', keychain])

        const [identity] = await identityHashes({ keychain, valid: false })
        if (!identity) fail(`${p12_path} has no code signing identity.`)
        if (!(await identityHashes({ keychain })).includes(identity)) {
            fail(
                `The identity of ${p12_path} is not valid: its certificate expired, was revoked or is not issued by Apple.`,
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

// Creates a certificate of the type given (development or distribution, see IDENTITY_TYPES)
// for a new key, and adds both to the default keychain (the login one), where codesign can use
// them. The key of App Store Connect is saved once Apple takes it. Returns { hash, name, p12,
// key }: the SHA-1 of the identity, which codesign takes, its name, the .p12 it is also kept in,
// in identities/ with its password next to it, to take it to another machine like a build
// server, and the key as saveCredentials returns it.
//
// Without its key the certificate is of no use, and a team may only have a few, so when a step
// after creating it fails, it is revoked.
export async function createIdentity(type, credentials, { spinner }) {
    const { name: type_name, certificateType } = IDENTITY_TYPES[type]
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-identity-'))
    const key_path = path.join(work_dir, 'identity.key')
    const certificate_path = path.join(work_dir, 'identity.pem')
    const p12_path = path.join(work_dir, 'identity.p12')
    const token = createToken(credentials)
    let certificate
    try {
        certificate = await spinner(`Requesting an ${type_name} certificate`, async () => {
            await exec(OPENSSL, ['genrsa', '-out', key_path, '2048'])
            const csr = await exec(OPENSSL, [
                'req',
                '-new',
                '-key',
                key_path,
                '-subj',
                '/CN=uno build',
            ])
            return api(token, 'POST', '/certificates', {
                type: 'certificates',
                attributes: { certificateType, csrContent: csr },
            })
        })
        const key = await saveCredentials(credentials)

        const der = Buffer.from(certificate.attributes.certificateContent, 'base64')
        const hash = createHash('sha1').update(der).digest('hex').toUpperCase()
        // PEM, the format every openssl reads: the pkcs12 of LibreSSL, the one of macOS, takes
        // no -inform.
        const body = der
            .toString('base64')
            .match(/.{1,64}/g)
            .join('\n')
        await writeFile(
            certificate_path,
            `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`,
        )
        // The name codesign shows, from the subject of the certificate.
        const subject = await exec(OPENSSL, [
            'x509',
            '-in',
            certificate_path,
            '-noout',
            '-subject',
            '-nameopt',
            'utf8,sep_multiline',
        ])
        const name = subject.match(/^\s*CN=(.+)$/m)?.[1] ?? certificate.attributes.name

        await spinner('Adding it to the keychain', async () => {
            // The password only protects the .p12 on its way into the keychain. It goes to openssl
            // in the environment, and is left out of the errors.
            const password = randomBytes(16).toString('hex')
            const secret = { env: { ...process.env, UNO_P12_PASSWORD: password }, hide: password }
            await exec(
                OPENSSL,
                [
                    'pkcs12',
                    '-export',
                    '-inkey',
                    key_path,
                    '-in',
                    certificate_path,
                    '-out',
                    p12_path,
                    '-passout',
                    'env:UNO_P12_PASSWORD',
                ],
                secret,
            )
            const keychain = (await exec('security', ['default-keychain'])).replace(
                /^\s*"|"\s*$/g,
                '',
            )
            await exec(
                'security',
                ['import', p12_path, '-k', keychain, '-P', password, '-T', '/usr/bin/codesign'],
                secret,
            )
            if (!(await identityHashes()).includes(hash)) {
                // Its issuer is missing: Apple's intermediate certificate, which Xcode installs.
                await exec('security', ['import', await wwdrCertificate(), '-k', keychain])
            }
            if (!(await identityHashes()).includes(hash)) {
                fail(
                    `The identity ${name} is in the keychain, but codesign does not take it as valid.`,
                )
            }
            // Only the user can read them: with both, anyone can sign as the team.
            await credentialsDir(IDENTITIES_DIR)
            await writeFile(path.join(IDENTITIES_DIR, `${hash}.p12`), await readFile(p12_path), {
                mode: 0o600,
            })
            await writeFile(path.join(IDENTITIES_DIR, `${hash}.password`), `${password}\n`, {
                mode: 0o600,
            })
        })

        return { hash, name, p12: path.join(IDENTITIES_DIR, `${hash}.p12`), key }
    } catch (error) {
        if (certificate) await revokeCertificate(token, certificate, spinner)
        throw error
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}

// Revokes a certificate that could not be added to the keychain. If that fails too, it says
// which one is left, to revoke it by hand.
async function revokeCertificate(token, certificate, spinner) {
    const label = certificate.attributes.name ?? certificate.id
    try {
        await spinner(`Revoking the certificate ${label}`, () =>
            api(token, 'DELETE', `/certificates/${certificate.id}`),
        )
    } catch (error) {
        console.error(
            `The certificate ${label} (${certificate.id}) could not be revoked: revoke it in Certificates, Identifiers & Profiles.`,
        )
    }
}

// Whether a file looks like a key of App Store Connect, for the --asc-key question.
export function checkKey(file) {
    if (!existsSync(expandHome(file))) return `App Store Connect key not found: ${file}`
    return file.endsWith('.p8') ? true : `Not a .p8 file: ${file}`
}

// The types of certificate that are signing identities for apps, the unified ones and the old
// ones of iOS.
const IDENTITY_CERTIFICATE_TYPES = new Set([
    'DEVELOPMENT',
    'DISTRIBUTION',
    'IOS_DEVELOPMENT',
    'IOS_DISTRIBUTION',
])

// The identities of the team in Apple, as { id, name, type, expires, hash, onThisMac, inP12 }:
// the certificate id, the name codesign shows, its type, when it expires, its SHA-1, whether its
// identity, with its key, is in a keychain of this Mac, and whether it is in a .p12 of
// identities/. Without its key in a keychain, the certificate cannot sign here; where else it
// may be, another Mac or a .p12 somewhere, cannot be known from here.
export async function listIdentities(credentials) {
    const token = createToken(credentials)
    const certificates = await api(token, 'GET', '/certificates?limit=200')
    const here = new Set(await identityHashes({ valid: false }))
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-certificates-'))
    try {
        const identities = []
        for (const certificate of certificates) {
            const { certificateType, certificateContent, expirationDate } = certificate.attributes
            if (!IDENTITY_CERTIFICATE_TYPES.has(certificateType)) continue
            const der = Buffer.from(certificateContent, 'base64')
            const hash = createHash('sha1').update(der).digest('hex').toUpperCase()
            // The name of the certificate in Apple leaves out what tells two apart, like the key
            // that made it; the subject has it.
            const der_path = path.join(work_dir, `${certificate.id}.cer`)
            await writeFile(der_path, der)
            const subject = await exec(OPENSSL, [
                'x509',
                '-inform',
                'DER',
                '-in',
                der_path,
                '-noout',
                '-subject',
                '-nameopt',
                'utf8,sep_multiline',
            ])
            identities.push({
                id: certificate.id,
                name: subject.match(/^\s*CN=(.+)$/m)?.[1] ?? certificate.attributes.name,
                type: certificateType,
                expires: expirationDate?.slice(0, 10),
                hash,
                onThisMac: here.has(hash),
                inP12: existsSync(path.join(IDENTITIES_DIR, `${hash}.p12`)),
            })
        }
        return identities
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}

// Revokes an identity of listIdentities in Apple, and removes what is left of it here: the
// certificate with its key from the keychain, and its .p12 and .password in identities/.
// Each step is a spinner of its own.
export async function revokeIdentity(credentials, identity, { spinner }) {
    const token = createToken(credentials)
    await spinner('Revoking it in Apple', () =>
        api(token, 'DELETE', `/certificates/${identity.id}`),
    )
    if (identity.onThisMac) {
        await spinner('Removing it from the keychain', () =>
            exec('security', ['delete-identity', '-Z', identity.hash]),
        )
    }
    const files = ['p12', 'password']
        .map((extension) => path.join(IDENTITIES_DIR, `${identity.hash}.${extension}`))
        .filter((file) => existsSync(file))
    if (files.length > 0) {
        await spinner('Removing its .p12', async () => {
            for (const file of files) await rm(file)
        })
    }
}

// Whether a key of App Store Connect is saved, even one whose .p8 is gone: there is something
// to forget.
export function hasSavedKey() {
    return existsSync(CREDENTIALS_PATH)
}

// The key id of the saved key, even one whose .p8 is gone, or undefined.
export function savedKeyId() {
    try {
        return JSON.parse(readFileSync(CREDENTIALS_PATH, 'utf8')).keyId
    } catch {
        return undefined
    }
}

// Forgets the saved key of App Store Connect: its file and its copy of the .p8, also when one of
// them is already gone. Only here: the API cannot revoke keys, which is done in App Store
// Connect. Returns { keyId } of the key it forgot, or undefined when none was saved.
export async function forgetCredentials() {
    if (!existsSync(CREDENTIALS_PATH)) return undefined
    let saved = {}
    try {
        saved = JSON.parse(readFileSync(CREDENTIALS_PATH, 'utf8'))
    } catch {}
    if (saved.keyFile) await rm(path.join(KEYS_DIR, path.basename(saved.keyFile)), { force: true })
    await rm(CREDENTIALS_PATH, { force: true })
    return { keyId: saved.keyId }
}

// Where uno keeps the provisioning profile of an app and a type:
// profiles/<bundle id>/<type>.mobileprovision.
export function profilePath(bundle_id, type = 'ios-development') {
    return path.join(PROFILES_DIR, path.basename(bundle_id), `${type}.mobileprovision`)
}

// Thrown by ensureBundleId when Apple has the bundle id for another team.
class BundleIdTaken extends Error {}

// Finds the bundle id in the team, or registers it, named after appName: Apple takes only letters,
// digits and spaces in the name. Bundle ids are unique in all of Apple, so another team may have
// it; then onTaken(bundle_id, message) gives another one to try, and without onTaken it fails.
// Returns { resource, registered, bundleId }, bundleId being the one it ended with.
export async function ensureBundleId(token, bundle_id, { spinner, appName, onTaken }) {
    for (let current = bundle_id; ;) {
        const found = await spinner(`Looking for ${current} in Apple`, async () => {
            const candidates = await api(
                token,
                'GET',
                `/bundleIds?filter[identifier]=${encodeURIComponent(current)}&limit=200`,
            )
            // The filter also matches ids that only start with it.
            return candidates.find((candidate) => candidate.attributes.identifier === current)
        })
        if (found) return { resource: found, registered: false, bundleId: current }
        try {
            const resource = await spinner(`Registering ${current}`, async () => {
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
            })
            return { resource, registered: true, bundleId: current }
        } catch (error) {
            if (!(error instanceof BundleIdTaken)) throw error
            const message = `${current} is taken in Apple, where bundle ids are unique.`
            if (!onTaken) fail(`${message} Pick another one.`)
            current = await onTaken(current, message)
        }
    }
}

// Creates the development profile of an app, and saves it where profilePath says. It has every
// development certificate of the team that has not expired, so it signs with the identity of any
// of its developers, and every iOS device the team has registered. The bundle id is registered
// first when the team does not have it. A profile uno made before for the app, which has the same
// name, is deleted first: a new one picks up the certificates and devices added since. appName
// names the bundle id when it is registered, and onTaken gives another one when it is taken (see
// ensureBundleId). Returns { path, bundleId, bundleRegistered, certificates, devices, expires },
// bundleId being the one the profile is for.
export async function createDevelopmentProfile(
    credentials,
    bundle_id,
    { spinner, appName, onTaken },
) {
    const token = createToken(credentials)
    const {
        resource: bundle_resource,
        registered,
        bundleId,
    } = await ensureBundleId(token, bundle_id, { spinner, appName, onTaken })
    const name = `uno ${bundleId} development`

    const now = new Date()
    const certificates = (await api(token, 'GET', '/certificates?limit=200')).filter(
        (certificate) =>
            ['DEVELOPMENT', 'IOS_DEVELOPMENT'].includes(certificate.attributes.certificateType) &&
            new Date(certificate.attributes.expirationDate) > now,
    )
    if (certificates.length === 0) {
        fail('The team has no development certificate. Create an identity first.')
    }
    const devices = (await api(token, 'GET', '/devices?filter[status]=ENABLED&limit=200')).filter(
        (device) => ['IOS', 'UNIVERSAL'].includes(device.attributes.platform),
    )
    if (devices.length === 0) {
        fail('The team has no iOS device registered, and a development profile needs one.')
    }

    const profile = await spinner('Creating the development profile', async () => {
        for (const old of await api(
            token,
            'GET',
            `/profiles?filter[name]=${encodeURIComponent(name)}&limit=200`,
        )) {
            if (old.attributes.name === name) await api(token, 'DELETE', `/profiles/${old.id}`)
        }
        return api(token, 'POST', '/profiles', {
            type: 'profiles',
            attributes: { name, profileType: 'IOS_APP_DEVELOPMENT' },
            relationships: {
                bundleId: { data: { type: 'bundleIds', id: bundle_resource.id } },
                certificates: {
                    data: certificates.map(({ id }) => ({ type: 'certificates', id })),
                },
                devices: { data: devices.map(({ id }) => ({ type: 'devices', id })) },
            },
        })
    })

    const saved_path = profilePath(bundleId)
    await credentialsDir(path.dirname(saved_path))
    await writeFile(saved_path, Buffer.from(profile.attributes.profileContent, 'base64'), {
        mode: 0o600,
    })
    return {
        path: saved_path,
        bundleId,
        bundleRegistered: registered,
        certificates: certificates.length,
        devices: devices.length,
        expires: profile.attributes.expirationDate?.slice(0, 10),
    }
}

// The kinds of identity that sign iOS apps; the keychain may also have ones for macOS.
const IOS_IDENTITY = /^(Apple|iPhone) (Development|Developer|Distribution):/

// The valid code signing identities of the keychain that sign iOS apps, as options of the
// --identity of uno build and uno run: their names, which codesign takes, or their SHA-1 when
// two have the same name. Looked up once, and only when asked or checked. Without any, it stops
// and says how to make one: the keychain may not exist, be empty or not be readable here.
let identities
export function signingIdentities() {
    if (identities) return identities
    const result = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
        encoding: 'utf8',
    })
    const found = [...(result.stdout ?? '').matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"$/gm)]
        .map(([, hash, name]) => ({ hash, name }))
        .filter(({ name }) => IOS_IDENTITY.test(name))
    // --identity also takes the SHA-1, which "uno credentials" prints.
    const repeated = (name) => found.filter((identity) => identity.name === name).length > 1
    identities = found.map(({ hash, name }) =>
        repeated(name)
            ? { value: hash, label: name, hint: hash.slice(0, 8) }
            : { value: name, aliases: [hash] },
    )
    if (identities.length === 0) {
        fail(
            'There is no signing identity for iOS in the keychain. Create one with: uno credentials ios --action identity',
        )
    }
    return identities
}
