// Apple certificates and their private keys are shared across projects. An Apple Distribution
// certificate can sign both an iOS app and a Mac App Store app for the same team.
// Kept in ~/.uno/credentials as an apple.certificate (see lib/credentials.js): a copy of the .p12, with what it says of
// it in its record, so that nothing else has to open it: its SHA-1, its kind, its name, its team, its password, when
// it expires and its id in Apple, which its page in developer.apple.com has.
//
// import takes a .p12 the user has, and create has Apple make one, with the team key of App Store Connect that uno
// keeps for the team (see api-key.mjs): a new key, made here, and its certificate, in a .p12 with a random password.
// With the team keys kept, uno asks Apple the certificates of their teams: import learns the id of the one imported,
// and list whether each one kept is still in Apple, active, or not, revoked, which is not kept: it asks each time.
//
// None is ever written over: one kept fails with credentials_exist, and the one removed is gone.
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { CERTIFICATES_URL, IDENTITY_KINDS, api, createToken, identityKind, p12Opens } from '../../../lib/apple.js'
import {
    addCredential,
    certificateFor,
    exportCredential,
    learnCredential,
    removeCredential,
    savedApiKeys,
    savedCertificates,
    savedCredential,
} from '../../../lib/credentials.js'
import { CommandError, emit, emitExec, fail } from '../../../lib/output.js'
import { issueIdentity, readCertificate as readDer, readP12 } from '../../publish/ios/identity.mjs'
import { keyWithTeam } from './api-key.mjs'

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
    const args = ['pkcs12', '-in', p12, '-nokeys', '-clcerts', '-passin', 'env:UNO_P12_SECRET']
    emitExec('openssl', args)
    const read = spawnSync('openssl', args, {
        encoding: 'utf8',
        env: { ...process.env, UNO_P12_SECRET: password },
    })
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
export async function importCertificate(file, platform = 'ios', expected = 'auto') {
    const source = path.resolve(file)
    const password = certificatePassword(source)
    const { sha1, name, team, serialNumber, expires } = readCertificate(source, file, password)
    const kind = identityKind(name)
    if (expected !== 'auto' && kind !== expected)
        fail(`Choose a .p12 with a ${IDENTITY_KINDS[expected].name} certificate.`, { code: 'invalid_credentials' })
    if (!certificateFor({ kind, name }, platform) || !team) {
        fail(`The certificate in ${file} cannot sign for ${platform} (${name}).`, {
            code: 'invalid_credentials',
        })
    }
    if (expires < new Date()) {
        fail(`The certificate of ${file} expired on ${expires.toISOString().slice(0, 10)}.`, {
            code: 'invalid_credentials',
        })
    }
    failIfKept(sha1, savedCertificates(platform))
    const { certificates } = await appleCertificates({ quiet: true })
    const id = certificates.find((certificate) => sameSerial(certificate.serialNumber, serialNumber))?.id
    return keepCertificate({ id, sha1, name, team, kind, serialNumber, expires, password, p12: readFileSync(source) })
}

// Fails when uno keeps the certificate of a SHA-1, among the ones given, or the ones it keeps.
function failIfKept(sha1, certificates) {
    const kept = certificates.find((certificate) => certificate.sha1 === sha1)
    if (kept) fail(`uno keeps this certificate already: ${kept.id}.`, { code: 'credentials_exist' })
}

// Keeps a certificate, its .p12 and what it says of it, and returns it as list gives it. One kept fails. id is the one
// of the certificate in Apple, when it is known.
export async function keepCertificate({ id, sha1, name, team, kind, serialNumber, expires, password, p12 }) {
    const record = await addCredential(
        'certificate',
        { sha1, kind, name, team, serialNumber, appleId: id ?? null, password, expires: expires.toISOString() },
        p12,
        (certificates) => failIfKept(sha1, certificates),
    )
    return describe(record)
}

// Has Apple create a certificate of the kind given with the team key of App Store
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

// A certificate as list and import give it: its record, without its password, with the name of its kind.
function describe({ password: _, file: __, ...record }) {
    return { ...record, label: IDENTITY_KINDS[record.kind]?.name }
}

// Whether two serial numbers, in hexadecimal, are the same one, written with leading zeros or in any case or not.
function sameSerial(a = '', b = '') {
    const plain = (serial) => serial.replace(/^0+/, '').toUpperCase()
    return plain(a) === plain(b)
}

// The certificates in Apple of the teams whose key uno keeps, as { certificates: [{ id, sha1, serialNumber, team }], teams,
// failed }, teams being the ids of the teams whose certificates are all there: those of a key Apple answered, whose
// team is the one kept with it, or else the one of its certificates, or of its bundle ids (see api-key.mjs). A key
// Apple does not answer, or that cannot be reached, is left out, with a warning, unless quiet, and failed is true.
export async function appleCertificates({ quiet = false } = {}) {
    const certificates = []
    const teams = new Set()
    let failed = false
    for (const key of savedApiKeys()) {
        try {
            const token = createToken({ keyId: key.keyId, issuerId: key.issuerId, keyPath: key.file })
            const found = await api(
                token,
                'GET',
                '/certificates?limit=200&fields[certificates]=serialNumber,certificateContent',
            )
            let own
            for (const certificate of found) {
                const { sha1, team } = readDer(Buffer.from(certificate.attributes.certificateContent, 'base64'))
                certificates.push({ id: certificate.id, sha1, serialNumber: certificate.attributes.serialNumber, team })
                teams.add(team)
                own = team
            }
            const { team: key_team } = await keyWithTeam(key, { token, found: own })
            if (key_team) teams.add(key_team)
        } catch (error) {
            if (!(error instanceof CommandError)) throw error
            failed = true
            if (!quiet) {
                emit('warn', {
                    text: `Could not ask Apple the certificates of the team of the key ${key.keyId}: ${error.message}`,
                })
            }
        }
    }
    return { certificates, teams, failed }
}

// The certificates kept, the ones that expire last first, as uno knows them without asking Apple, which the TUI shows
// while list asks.
export function keptCertificates(platform = 'ios') {
    return savedCertificates(platform).map(describe)
}

// The certificates kept, the ones that expire last first, each with its status in Apple: active, revoked when Apple
// has the certificates of its team without it, expired, no_key when uno keeps no key of its team, as for one of a team
// of another account, or unknown when a key could not ask Apple, which may be the one of its team, as without a
// network. The id in Apple of each, once found, is kept with it.
export async function listCertificates(platform = 'ios') {
    const kept = savedCertificates(platform)
    const expired = (certificate) => new Date(certificate.expires) < new Date()
    if (kept.length === 0) return { certificates: [] }
    const apple = await appleCertificates()
    const listed = []
    for (const certificate of kept) {
        const found = apple.certificates.find((candidate) => sameSerial(candidate.serialNumber, certificate.serialNumber))
        const status = expired(certificate)
            ? 'expired'
            : found
              ? 'active'
              : apple.teams.has(certificate.team)
                ? 'revoked'
                : apple.failed
                  ? 'unknown'
                  : 'no_key'
        const learned =
            found && found.id !== certificate.appleId
                ? ((await learnCredential(certificate.id, { appleId: found.id })) ?? certificate)
                : certificate
        listed.push({ ...describe(learned), status })
    }
    return { certificates: listed }
}

function certificateOf(id, platform) {
    const saved = savedCredential('certificate', id)
    if (!saved || !certificateFor(saved, platform))
        fail(`uno keeps no ${platform} certificate ${id}.`, {
            code: 'not_found',
            hint: `uno credentials --platform ${platform} --type certificate --action list lists them.`,
        })
    return saved
}

// Export the .p12 with its password next to it as import expects.
export async function exportCertificate(id, dir, platform = 'ios') {
    const saved = certificateOf(id, platform)
    const files = await exportCredential(saved, dir, `apple-${saved.kind}-${saved.sha1.slice(0, 8)}.p12`)
    return { ...describe(saved), ...files }
}

// Removes a certificate by its id.
export async function removeCertificate(id, platform = 'ios') {
    certificateOf(id, platform)
    const removed = await removeCredential('certificate', id)
    if (!removed) {
        fail(`uno keeps no certificate ${id}.`, {
            code: 'not_found',
            hint: `uno credentials --platform ${platform} --type certificate --action list lists them.`,
        })
    }
    return { removed: describe(removed) }
}
