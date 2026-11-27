// Where uno keeps the credentials, in ~/.uno/credentials, which only the user can read. Those of a project go by the id
// of its uno.config.json, which uno create writes, so that its title and the ids of its apps can change:
//
//   projects/<id>/android/upload.jks    the upload key of the project, PKCS12, one key
//   projects/<id>/android/upload.json   { password, sha1, sha256, expires, created }
//   projects/<id>/ios/<distribution>.mobileprovision   the provisioning profile of the project for development,
//                                       ad-hoc, app-store or enterprise
//   projects/<id>/ios/<distribution>.json   { name, uuid, team, appId, type, certificates, devices, expires, created }
//
// The certificates of Apple are of the account, not of a project, and sign the apps of all of them:
//
//   apple/certificates/<SHA-1>.p12      a certificate and its key, by the SHA-1 of the certificate
//   apple/certificates/<SHA-1>.json     { name, team, kind, serialNumber, password, expires, created, certificateId,
//                                       status }, its id in Apple and its status there as last asked, when known
//
// So are the team keys of App Store Connect, one for each team, by the issuer id of the team:
//
//   apple/api-keys/<issuer id>.p8       the private key, which Apple lets download only once
//   apple/api-keys/<issuer id>.json     { keyId, issuerId, created, teamId }, teamId when it is known
//
// uno credentials writes them, and uno build reads them.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fail } from './output.js'

export const CREDENTIALS_DIR = path.join(homedir(), '.uno/credentials')
export const PROJECTS_DIR = path.join(CREDENTIALS_DIR, 'projects')
export const CERTIFICATES_DIR = path.join(CREDENTIALS_DIR, 'apple/certificates')
export const API_KEYS_DIR = path.join(CREDENTIALS_DIR, 'apple/api-keys')
// The distributions of an iOS app, each with a profile of its own.
export const IOS_DISTRIBUTIONS = ['development', 'ad-hoc', 'app-store', 'enterprise']

// The folder of the Android credentials of a project.
export function androidDir(id) {
    return path.join(PROJECTS_DIR, path.basename(id), 'android')
}

// The folder of the iOS credentials of a project.
export function iosDir(id) {
    return path.join(PROJECTS_DIR, path.basename(id), 'ios')
}

// A file and the .json next to it, as { [key]: file, ...what the .json says }, or undefined when either is not there.
function withInfo(key, file) {
    const info_path = file.replace(/\.\w+$/, '.json')
    if (!existsSync(file) || !existsSync(info_path)) return undefined
    try {
        return { [key]: file, ...JSON.parse(readFileSync(info_path, 'utf8')) }
    } catch {
        return undefined
    }
}

// The provisioning profile kept for a project and a distribution, as { file, ...its .json }, or undefined.
export function savedProfile(id, distribution) {
    return withInfo('file', path.join(iosDir(id), `${distribution}.mobileprovision`))
}

// The provisioning profiles kept for a project, in the order of IOS_DISTRIBUTIONS.
export function savedProfiles(id) {
    return IOS_DISTRIBUTIONS.map((distribution) => savedProfile(id, distribution)).filter(Boolean)
}

// The certificates kept, as { file, sha1, ...its .json }, the ones that expire last first.
export function savedCertificates() {
    if (!existsSync(CERTIFICATES_DIR)) return []
    return readdirSync(CERTIFICATES_DIR)
        .filter((name) => name.endsWith('.p12'))
        .flatMap((name) => {
            const saved = withInfo('file', path.join(CERTIFICATES_DIR, name))
            return saved ? [{ sha1: name.slice(0, -4), ...saved }] : []
        })
        .sort((a, b) => String(b.expires).localeCompare(String(a.expires)))
}

// The team keys of App Store Connect kept, as { file, ...its .json }, the ones imported first first.
export function savedApiKeys() {
    if (!existsSync(API_KEYS_DIR)) return []
    return readdirSync(API_KEYS_DIR)
        .filter((name) => name.endsWith('.p8'))
        .flatMap((name) => {
            const saved = withInfo('file', path.join(API_KEYS_DIR, name))
            return saved ? [saved] : []
        })
        .sort((a, b) => String(a.created).localeCompare(String(b.created)))
}

// Whether a file is one of the folder given of ~/.uno/credentials, with the extension given: what remove takes, so
// that it never deletes a file of the user by mistake.
export function keptIn(file, dir, extension) {
    const resolved = path.resolve(file)
    return path.dirname(resolved) === dir && resolved.endsWith(extension)
}

// The upload key kept for a project, as { keystore, password, sha1, sha256, expires, created }, or undefined
// when it has none.
export function savedKeystore(id) {
    const dir = androidDir(id)
    const keystore = path.join(dir, 'upload.jks')
    const info_path = path.join(dir, 'upload.json')
    if (!existsSync(keystore) || !existsSync(info_path)) return undefined
    return { keystore, ...JSON.parse(readFileSync(info_path, 'utf8')) }
}

// The id of the project of the uno.config.json given, which fails when it is not there or cannot be read, or has no id.
export function projectId(config_path) {
    let config
    try {
        config = JSON.parse(readFileSync(path.resolve(config_path), 'utf8'))
    } catch {}
    if (!config) {
        fail(`There is no project here: ${config_path} was not found.`, {
            code: 'no_project',
            hint: 'Run it in the folder of a project, or pass its uno.config.json with --config.',
        })
    }
    if (typeof config.id !== 'string' || !config.id) {
        fail(`The project has no id in ${config_path}, which its credentials are kept by.`, {
            code: 'no_project_id',
            hint: 'Projects made by uno create have one. Add "id" to uno.config.json, with a new UUID.',
        })
    }
    return config.id
}

// Writes a file only its owner can read, in folders only its owner can open: with a credential and its password, anyone
// signs as its owner.
export async function writePrivate(file, data) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, data, { mode: 0o600 })
    await chmod(file, 0o600)
}
