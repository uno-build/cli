// The certificates of Apple that uno keeps, of the account and not of a project: each .p12 with its certificate and
// its key, which signs the apps of every project whose provisioning profile includes it (see build/ios/credentials.mjs).
// Kept in ~/.uno/credentials/apple/certificates (see lib/credentials.js) as <SHA-1>.p12, a copy of the one imported,
// with what it says of it in <SHA-1>.json, so that nothing else has to open it: its name, its team, its kind, its
// password and when it expires.
//
// import takes a .p12 the user has, and create has Apple make one, with the team key of App Store Connect that uno
// keeps for the team (see api-key.mjs): a new key, made here, and its certificate, in a .p12 with a random password.
//
// None is ever written over: one kept fails with credentials_exist, and the one removed is gone.
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { CERTIFICATES_URL, IDENTITY_KINDS, createToken, identityKind, p12Opens } from '../../../lib/apple.js'
import {
    CERTIFICATES_DIR,
    keptIn,
    savedApiKeys,
    savedCertificates,
    writePrivate,
} from '../../../lib/credentials.js'
import { CommandError, fail } from '../../../lib/output.js'
import { issueIdentity, readP12 } from '../../publish/ios/identity.mjs'
import { homePath } from '../../build/native.mjs'

const PASSWORD_HINT = 'Give it in UNO_CERTIFICATE_PASSWORD, or in a .password file next to the .p12.'

// The password of a .p12 to import: UNO_CERTIFICATE_PASSWORD, or else the .password file next to it; empty without
// either, which some .p12 have.
export function certificatePassword(p12) {
    if (process.env.UNO_CERTIFICATE_PASSWORD !== undefined) return process.env.UNO_CERTIFICATE_PASSWORD
    const password_path = p12.replace(/\.p12$/, '.password')
    return existsSync(password_path) ? readFileSync(password_path, 'utf8').trim() : ''
}

// The certificate of a .p12 encrypted with AES, which node-forge does not read, by openssl: { sha1, name, team,
// expires }, or undefined when it does not open.
function opensslCertificate(p12, password) {
    const read = spawnSync(
        'openssl',
        ['pkcs12', '-in', p12, '-nokeys', '-clcerts', '-passin', 'env:UNO_P12_SECRET'],
        { encoding: 'utf8', env: { ...process.env, UNO_P12_SECRET: password } },
    )
    const pem = read.status === 0 && read.stdout.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)
    if (!pem) return undefined
    const certificate = new X509Certificate(pem[0])
    const field = (name) => certificate.subject.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]
    return {
        sha1: certificate.fingerprint.replaceAll(':', ''),
        name: field('CN'),
        team: field('OU'),
        serialNumber: certificate.serialNumber.replace(/^0+/, ''),
        expires: new Date(certificate.validTo),
    }
}

// What a .p12 has: its certificate, read with its password, which fails when it does not open it.
function readCertificate(p12, file, password) {
    const opens = p12Opens(p12, password)
    if (opens === false) {
        fail(`The password does not open ${file}.`, { code: 'invalid_credentials', hint: PASSWORD_HINT })
    }
    if (opens) {
        try {
            return readP12(readFileSync(p12), password)
        } catch (error) {
            fail(`${file} cannot be imported: ${error.message}`, { code: 'invalid_credentials' })
        }
    }
    return (
        opensslCertificate(p12, password) ??
        fail(`${file} could not be opened.`, { code: 'invalid_credentials', hint: PASSWORD_HINT })
    )
}

// Imports the certificate of a .p12, with its password, as one of the account.
export async function importCertificate(file) {
    const source = path.resolve(file)
    const password = certificatePassword(source)
    const { sha1, name, team, serialNumber, expires } = readCertificate(source, file, password)
    const kind = identityKind(name)
    if (!kind) {
        fail(`${file} is not an Apple Development or Apple Distribution certificate: it is ${name}.`, {
            code: 'invalid_credentials',
        })
    }
    if (expires < new Date()) {
        fail(`The certificate of ${file} expired on ${expires.toISOString().slice(0, 10)}.`, {
            code: 'invalid_credentials',
        })
    }
    return keepCertificate({ sha1, name, team, kind, serialNumber, expires, password, p12: readFileSync(source) })
}

// Keeps a certificate, its .p12 and what it says of it, and returns it as list gives it. One kept fails.
async function keepCertificate({ sha1, name, team, kind, serialNumber, expires, password, p12: data }) {
    const p12 = path.join(CERTIFICATES_DIR, `${sha1}.p12`)
    if (existsSync(p12)) {
        fail(`uno keeps this certificate already: ${homePath(p12)}.`, { code: 'credentials_exist' })
    }
    await writePrivate(p12, data)
    const info = {
        name,
        team,
        kind,
        serialNumber,
        password,
        expires: expires.toISOString(),
        created: new Date().toISOString(),
    }
    await writePrivate(p12.replace(/\.p12$/, '.json'), `${JSON.stringify(info, null, 4)}\n`)
    return describe({ file: p12, sha1, ...info })
}

// Has Apple create a certificate of the kind given, development or distribution, with the team key of App Store
// Connect kept for the team of issuerId, and keeps it. Apple allows few distribution certificates at once in a team:
// when it has them, it fails with certificate_limit.
export async function createCertificate(kind, issuerId) {
    const key = savedApiKeys().find((saved) => saved.issuerId === issuerId)
    const token = createToken({ keyId: key.keyId, issuerId, keyPath: key.file })
    const label = IDENTITY_KINDS[kind].name
    try {
        return await issueIdentity(token, kind, (identity) => keepCertificate({ ...identity, kind }))
    } catch (error) {
        const status = error instanceof CommandError && error.details.status
        if (status === 409) {
            fail(`Apple did not create the ${label} certificate: ${error.message}`, {
                code: 'certificate_limit',
                hint: `The team may have as many as Apple allows: revoke one in ${CERTIFICATES_URL}, or import its .p12, if you have it.`,
            })
        }
        if (status === 403) {
            fail(`The key ${key.keyId} cannot create certificates: ${error.message}`, {
                code: 'forbidden',
                hint: 'Its role in App Store Connect has to be Admin, or one with access to Certificates, Identifiers & Profiles.',
            })
        }
        throw error
    }
}

// A certificate as list and import give it: without its password.
function describe({ file, sha1, name, team, kind, expires }) {
    return { file, sha1, name, team, kind, label: IDENTITY_KINDS[kind]?.name, expires }
}

// The certificates kept, the ones that expire last first.
export function listCertificates() {
    return { certificates: savedCertificates().map(describe) }
}

// Removes a certificate for good, by the path uno keeps it at.
export async function removeCertificate(file) {
    const p12 = path.resolve(file)
    if (!keptIn(p12, CERTIFICATES_DIR, '.p12')) {
        fail(`${file} is not a certificate that uno keeps.`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'certificate-path',
            hint: `They are the .p12 in ${homePath(CERTIFICATES_DIR)}, which --action list gives.`,
        })
    }
    if (!existsSync(p12)) fail(`uno keeps no certificate ${homePath(p12)}.`, { code: 'not_found' })
    await rm(p12, { force: true })
    await rm(p12.replace(/\.p12$/, '.json'), { force: true })
    return { removed: p12 }
}
