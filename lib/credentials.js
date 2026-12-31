// Where uno keeps the credentials: their files in ~/.uno/credentials, which only the user can open, with nothing else in
// it, each one named by its SHA-256, with no extension, as the files of a store of blobs are; and next to it, in
// ~/.uno/credentials.json, like projects.json, what each one is, as a list of records, which only the user can read:
//
//   { id, type, project, blob, ...what the type says of it, created }
//
// id is a UUID of the record, which uno credentials removes it by; type is one of TYPES, by its ecosystem; project is
// the id of the uno.config.json of the project it is of, which uno create writes, so that its title and the ids of its
// apps can change, or null for the ones of the account; and blob is the SHA-256 of its file. By type:
//
//   android.keystore    sha1, sha256, password, expires              the upload key of a project, PKCS12, one key,
//                                                                    upload; one for each project
//   apple.certificate   sha1, kind, name, team, serialNumber, appleId, password, expires
//                                                                    a .p12 of the account, with its key; one for each
//                                                                    SHA-1; appleId is its id in Apple, or null
//   apple.api-key       keyId, issuerId, team                        a team key of App Store Connect, its .p8; one for
//                                                                    each team, by its issuer id; team is null when
//                                                                    not known yet
//   apple.profile       platform, distribution, name, uuid, team, appId, appleId, certificates, devices, expires
//                                                                    a provisioning profile of a project, for ios; one
//                                                                    for each project, platform and distribution;
//                                                                    certificates are the SHA-1 of the ones it includes
//   google.service-account-key  email, projectId, keyId, clientId    the key of a Google service account, its .json,
//                                                                    which publishes to Google Play; one for each
//                                                                    service account, by its email; clientId is the
//                                                                    unique id of the service account
//
// A file is never written over, and is gone once no record has it. What Apple says of each, like whether it was
// revoked, is not kept: list asks it each time. What does not change once known, like the id in Apple, is kept when
// it is learned. export writes a copy of one where it is asked, named as it is known, with its password next to it.
//
// The list is written whole each time, to a file of its own first, which then takes its place, so that it is never
// left half written, and under a lock, ~/.uno/credentials.lock, so that two commands at once do not lose what the
// other wrote. uno credentials writes it, and uno build and uno submit read it.
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmdirSync, rmSync, writeSync } from 'node:fs'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fail } from './output.js'

export const CREDENTIALS_DIR = path.join(homedir(), '.uno/credentials')
export const CREDENTIALS_FILE = path.join(homedir(), '.uno/credentials.json')
const LOCK_FILE = path.join(homedir(), '.uno/credentials.lock')
// How long a command waits for the lock of another, which holds it only while it writes the list.
const LOCK_WAIT = 10_000

// The type of a record, by the type of uno credentials.
export const TYPES = {
    keystore: 'android.keystore',
    certificate: 'apple.certificate',
    profile: 'apple.profile',
    'api-key': 'apple.api-key',
    'service-account-key': 'google.service-account-key',
}
// The distributions of an iOS app, each with a profile of its own.
export const IOS_DISTRIBUTIONS = ['app-development', 'ad-hoc', 'app-store', 'enterprise']

// A path under the home as ~/…, for messages.
const shown = (file) => (file.startsWith(`${homedir()}${path.sep}`) ? `~${file.slice(homedir().length)}` : file)

// The file of a record.
export function blobPath(record) {
    return path.join(CREDENTIALS_DIR, record.blob)
}

// A record as uno reads it: with file, the path of its file, which is not kept.
const withFile = (record) => ({ ...record, file: blobPath(record) })

// The records kept, or none when there is no list yet. A list that cannot be read fails: written again, it would lose
// every credential.
export function readCredentials() {
    let text
    try {
        text = readFileSync(CREDENTIALS_FILE, 'utf8')
    } catch (error) {
        if (error.code === 'ENOENT') return []
        throw error
    }
    let records
    try {
        records = JSON.parse(text)
    } catch {}
    if (!Array.isArray(records)) {
        fail(`${shown(CREDENTIALS_FILE)} cannot be read: it is not a list of credentials.`, {
            code: 'credentials_unreadable',
            hint: 'Put back the copy you have of it, or fix it by hand.',
        })
    }
    return records
}

// The records of a type of uno credentials, each with its file.
function saved(type) {
    return readCredentials()
        .filter((record) => record.type === TYPES[type])
        .map(withFile)
}

// The record of an id, of the type given, with its file, or undefined.
export function savedCredential(type, id) {
    return saved(type).find((record) => record.id === id)
}

// The record whose file is the one given, with its file, or undefined: a path into ~/.uno/credentials, like a kept
// keystore imported into another project.
export function credentialOfFile(file) {
    const resolved = path.resolve(file)
    if (path.dirname(resolved) !== CREDENTIALS_DIR) return undefined
    return readCredentials()
        .map(withFile)
        .find((record) => record.file === resolved)
}

// The upload key of a project, or undefined when it has none.
export function savedKeystore(project) {
    return saved('keystore').find((record) => record.project === project)
}

// The keystores of the projects given, or of every one.
export function savedKeystores(projects) {
    return saved('keystore').filter((record) => !projects || projects.includes(record.project))
}

// The provisioning profile of a project for an iOS distribution, or undefined.
export function savedProfile(project, distribution) {
    return saved('profile').find(
        (record) => record.project === project && record.platform === 'ios' && record.distribution === distribution,
    )
}

// The provisioning profiles of the projects given, or of every one, by project, in the order of IOS_DISTRIBUTIONS.
export function savedProfiles(projects) {
    const order = (record) => IOS_DISTRIBUTIONS.indexOf(record.distribution)
    return saved('profile')
        .filter((record) => !projects || projects.includes(record.project))
        .sort((a, b) => String(a.project).localeCompare(String(b.project)) || order(a) - order(b))
}

// Apple Distribution signs for both stores. Legacy iPhone distribution certificates only sign iOS apps.
export function certificateFor({ kind, name = '' }, platform) {
    if (kind === 'distribution') return platform !== 'macos' || name.startsWith('Apple Distribution:')
    if (kind === 'development') return platform !== 'macos'
    return platform !== 'ios' && ['mac-installer', 'mac-application', 'developer-id'].includes(kind)
}

export function savedCertificates(platform = 'ios') {
    return saved('certificate')
        .filter((certificate) => certificateFor(certificate, platform))
        .sort((a, b) => String(b.expires).localeCompare(String(a.expires)))
}

// The team keys of App Store Connect, the ones imported first first.
export function savedApiKeys() {
    return saved('api-key').sort((a, b) => String(a.created).localeCompare(String(b.created)))
}

// The keys of the Google service accounts, the ones imported first first.
export function savedServiceAccountKeys() {
    return saved('service-account-key').sort((a, b) => String(a.created).localeCompare(String(b.created)))
}

// Writes a file only its owner can read, in folders only its owner can open: with a credential and its password, anyone
// signs as its owner.
export async function writePrivate(file, data) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, data, { mode: 0o600 })
    await chmod(file, 0o600)
}

// Fails with credentials_unwritable for an error of writing in the folder given that is not of uno, like a folder
// without the permission to write in it, or else throws it as it is.
function failUnwritable(error, dir) {
    if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EROFS') {
        fail(`${shown(dir)} cannot be written: ${error.message}`, { code: 'credentials_unwritable' })
    }
    throw error
}

// Writes a file whole, private, through a file of its own that then takes its place.
async function replacePrivate(file, data) {
    const temporary = `${file}.${process.pid}.tmp`
    try {
        await writePrivate(temporary, data)
        await rename(temporary, file)
    } catch (error) {
        failUnwritable(error, path.dirname(file))
    } finally {
        await rm(temporary, { force: true })
    }
}

// Whether the process of a pid is running.
function running(pid) {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return error.code === 'EPERM'
    }
}

// Takes the lock of the list, and returns what releases it. A lock whose process is gone, as when it was stopped, is
// taken; one held longer than LOCK_WAIT fails.
async function lock() {
    await mkdir(path.dirname(LOCK_FILE), { recursive: true, mode: 0o700 })
    const started = Date.now()
    for (;;) {
        try {
            const fd = openSync(LOCK_FILE, 'wx', 0o600)
            writeSync(fd, String(process.pid))
            closeSync(fd)
            return () => rmSync(LOCK_FILE, { force: true })
        } catch (error) {
            if (error.code !== 'EEXIST') failUnwritable(error, path.dirname(LOCK_FILE))
        }
        let holder
        try {
            holder = Number(readFileSync(LOCK_FILE, 'utf8'))
        } catch {}
        if (holder && !running(holder)) {
            rmSync(LOCK_FILE, { force: true })
            continue
        }
        if (Date.now() - started > LOCK_WAIT) {
            fail(`Another uno is writing ${shown(CREDENTIALS_FILE)}.`, {
                code: 'credentials_locked',
                hint: `Try again. If no other uno is running, remove ${shown(LOCK_FILE)}.`,
            })
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
    }
}

// Runs task(records, write) with the list as it is, under the lock: task changes the list in place, and writes it with
// write.
async function locked(task) {
    const release = await lock()
    try {
        return await task(readCredentials(), (records) =>
            replacePrivate(CREDENTIALS_FILE, `${JSON.stringify(records, null, 4)}\n`),
        )
    } finally {
        release()
    }
}

// A wizard owns a temporary directory shared only by its two CLI calls. Its identifier
// carries no key material and never becomes a command argument or credential record.
function developerDirectory(session) {
    if (!session) return path.join(homedir(), '.uno/developer-id')
    if (!/^[a-f0-9-]{36}$/.test(session)) fail('Invalid Developer ID session.', { code: 'invalid_arg' })
    return path.join(tmpdir(), 'uno-developer-id-' + session)
}

function developerFiles(team, session) {
    if (!/^[A-Z0-9]{10}$/.test(team)) fail('Invalid Apple Team ID.', { code: 'invalid_arg' })
    const dir = developerDirectory(session)
    return {
        dir,
        key: path.join(dir, 'private', team),
        csr: path.join(dir, 'requests', `DeveloperID-${team}.certSigningRequest`),
    }
}

export function temporaryDeveloperRequest(team) {
    const session = randomUUID()
    const { dir, key, csr } = developerFiles(team, session)
    mkdirSync(dir, { mode: 0o700 })
    return {
        env: { UNO_DEVELOPER_ID_SESSION: session },
        clear() {
            rmSync(path.dirname(key), { recursive: true, force: true })
            rmSync(csr, { force: true })
            // The user may have downloaded the .cer to the folder we revealed.
            for (const folder of [path.dirname(csr), dir]) {
                try {
                    rmdirSync(folder)
                } catch (error) {
                    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
                }
            }
        },
    }
}

// Standalone CLI calls need the private key between creation and --cer. A new
// creation replaces it. Only the public request goes in the folder shown to Apple.
export function developerRequest(team, generate) {
    const { key, csr } = developerFiles(team, process.env.UNO_DEVELOPER_ID_SESSION)
    return locked(async () => {
        if (generate) {
            const { keyPem, requestPem } = generate()
            await rm(csr, { force: true })
            await replacePrivate(key, keyPem)
            try {
                await replacePrivate(csr, requestPem)
            } catch (error) {
                await rm(key, { force: true })
                throw error
            }
            return { csr }
        }
        if (!existsSync(key))
            fail(`No signing key for ${team}. Create a signing request first.`, { code: 'not_found' })
        const stored = readFileSync(key, 'utf8')
        // Accept a certificate issued before the CLI stopped storing the entire request.
        let keyPem = stored
        if (stored.startsWith('{')) {
            try {
                keyPem = JSON.parse(stored).keyPem
            } catch {
                fail('Could not read the Developer ID key.', { code: 'credentials_unreadable' })
            }
        }
        return {
            keyPem,
            clear: () => locked(async () => {
                if (!existsSync(key) || readFileSync(key, 'utf8') !== stored) return
                await rm(csr, { force: true })
                await rm(key)
            }),
        }
    })
}

// Keeps a credential of a type of uno credentials: its file, data, by its SHA-256, and its record, { id, type,
// [platform], project, blob, ...fields, created }, which it returns with its file. taken, given the records of the type
// with their files, fails when there is one already where this one goes, as for the keystore of a project: it is
// asked under the lock, so that two at once do not both keep one.
export function addCredential(type, { platform, project = null, ...fields }, data, taken) {
    const blob = createHash('sha256').update(data).digest('hex')
    return locked(async (records, write) => {
        taken?.(records.filter((record) => record.type === TYPES[type]).map(withFile))
        const file = path.join(CREDENTIALS_DIR, blob)
        if (!existsSync(file)) await replacePrivate(file, data)
        const record = {
            id: randomUUID(),
            type: TYPES[type],
            ...(platform ? { platform } : {}),
            project,
            blob,
            ...fields,
            created: new Date().toISOString(),
        }
        records.push(record)
        await write(records)
        return withFile(record)
    })
}

// Removes the credential of an id, of a type of uno credentials, and its file when no other record has it. Returns the
// record removed, or undefined when there is none.
export function removeCredential(type, id) {
    return locked(async (records, write) => {
        const index = records.findIndex((record) => record.id === id && record.type === TYPES[type])
        if (index === -1) return undefined
        const [record] = records.splice(index, 1)
        await write(records)
        if (!records.some((other) => other.blob === record.blob)) await rm(blobPath(record), { force: true })
        return withFile(record)
    })
}

// Keeps what was learned of a credential, like its id in Apple, when it changes it; a record removed meanwhile is
// left out. Returns the record, with its file.
export function learnCredential(id, fields) {
    return locked(async (records, write) => {
        const record = records.find((candidate) => candidate.id === id)
        if (!record) return undefined
        if (Object.entries(fields).some(([name, value]) => record[name] !== value)) {
            Object.assign(record, fields)
            await write(records)
        }
        return withFile(record)
    })
}

// A name for a file made of a text, like the title of a project: in lowercase, its accents left out, and with a dash
// for anything else than letters and digits: My Game! is my-game. Empty, it is credential.
export function fileName(text) {
    const name = String(text ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
    return name || 'credential'
}

// Writes a copy of the file of a record into dir, as name, and its password, when it has one, next to it as <name
// without its extension>.password, both private: as import takes them back, with the password found next to the file.
// Nothing is written over: when either is there, it fails with file_exists, and writes neither. Returns { file,
// passwordFile }, passwordFile null without a password.
export async function exportCredential(record, dir, name) {
    const folder = path.resolve(dir)
    const file = path.join(folder, name)
    const passwordFile = record.password === undefined ? null : `${file.replace(/\.[^./]+$/, '')}.password`
    for (const target of [file, passwordFile].filter(Boolean)) {
        if (existsSync(target)) {
            fail(`${shown(target)} is there already.`, {
                code: 'file_exists',
                hint: 'Export it to another folder, or move that file first.',
            })
        }
    }
    const written = []
    try {
        await writeFile(file, readFileSync(blobPath(record)), { flag: 'wx', mode: 0o600 })
        written.push(file)
        if (passwordFile) await writeFile(passwordFile, `${record.password}\n`, { flag: 'wx', mode: 0o600 })
    } catch (error) {
        for (const done of written) await rm(done, { force: true })
        if (!['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR'].includes(error.code)) throw error
        fail(`${shown(folder)} cannot be written: ${error.message}`, { code: 'invalid_arg', exitCode: 2, arg: 'dir' })
    }
    return { file, passwordFile }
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
