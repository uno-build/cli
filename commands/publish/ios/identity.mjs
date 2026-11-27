// What certificate.mjs and profile.mjs share: the key, the certificate request, the .p12
// and the certificate, made and read with node:crypto and node-forge, so they run on any system,
// and the options both take. It is a module, not a script.
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import forge from 'node-forge'
import { CERTIFICATES_URL, IDENTITY_KINDS, api, writePrivate } from '../../../lib/apple.js'
import { emit, fail } from '../../../lib/output.js'

// Kept here too for the scripts that import it from this module.
export { writePrivate }

// A new RSA key and a certificate signing request for it, both PEM. The key is made by node:crypto,
// much faster than node-forge, and node-forge makes the request, which node:crypto cannot.
export function createKeyAndRequest() {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const key_pem = privateKey.export({ type: 'pkcs1', format: 'pem' })
    const key = forge.pki.privateKeyFromPem(key_pem)
    const request = forge.pki.createCertificationRequest()
    request.publicKey = forge.pki.setRsaPublicKey(key.n, key.e)
    // Apple ignores the subject and writes its own into the certificate.
    request.setSubject([{ name: 'commonName', value: 'uno build' }])
    request.sign(key, forge.md.sha256.create())
    return { keyPem: key_pem, requestPem: forge.pki.certificationRequestToPem(request) }
}

// The certificate Apple issued, DER, read for what the JSON says of it: its SHA-1, which is how
// codesign names the identity, its common name, and the team, the organizational unit.
export function readCertificate(der) {
    const certificate = forge.pki.certificateFromAsn1(
        forge.asn1.fromDer(forge.util.createBuffer(der.toString('binary'))),
    )
    // Apple writes them as UTF8String, which node-forge reads as the bytes of the UTF-8.
    const field = (name) => {
        const attribute = certificate.subject.getField(name)
        if (!attribute) return undefined
        return attribute.valueTagClass === forge.asn1.Type.UTF8
            ? forge.util.decodeUtf8(attribute.value)
            : attribute.value
    }
    return {
        sha1: createHash('sha1').update(der).digest('hex').toUpperCase(),
        name: field('CN'),
        team: field('OU'),
        certificate,
    }
}

// The key and its certificate in a .p12 encrypted with the password, with 3DES: the encryption
// that security import on macOS reads, which the AES of the default of node-forge may not be.
export function createP12(key_pem, certificate, password) {
    const p12 = forge.pkcs12.toPkcs12Asn1(
        forge.pki.privateKeyFromPem(key_pem),
        [certificate],
        password,
        { algorithm: '3des', friendlyName: 'uno build' },
    )
    return Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary')
}

// A serial number as Apple gives it: hexadecimal in capitals, without leading zeros.
export function serialNumber(hex) {
    return hex.replace(/^0+/, '').toUpperCase()
}

// The certificate of a .p12, as { serialNumber, sha1, name, team, expires }: its serial number,
// which says which certificate of the team it is, its SHA-1, which is how codesign and the
// profiles name it, its common name, its team and when it expires. It fails when the password
// does not open it, or when its key is not the one of its certificate.
export function readP12(der, password) {
    let p12
    try {
        p12 = forge.pkcs12.pkcs12FromAsn1(
            forge.asn1.fromDer(forge.util.createBuffer(der.toString('binary'))),
            password,
        )
    } catch {
        fail('The .p12 could not be opened with the password given.', { code: 'signing_failed' })
    }
    const bag = (type) => p12.getBags({ bagType: type })[type]?.[0]
    const certificate = bag(forge.pki.oids.certBag)?.cert
    const key = (bag(forge.pki.oids.pkcs8ShroudedKeyBag) ?? bag(forge.pki.oids.keyBag))?.key
    if (!certificate || !key) {
        fail('The .p12 does not have a certificate and its key.', { code: 'signing_failed' })
    }
    if (certificate.publicKey.n.compareTo(key.n) !== 0) {
        fail('The key of the .p12 is not the one of its certificate.', { code: 'signing_failed' })
    }
    const certificate_der = Buffer.from(
        forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes(),
        'binary',
    )
    const { sha1, name, team } = readCertificate(certificate_der)
    return {
        serialNumber: serialNumber(certificate.serialNumber),
        sha1,
        name,
        team,
        expires: certificate.validity.notAfter,
    }
}

// The options of a script: all of them required, and the files among them there.
export function parseOptions(names, { files = [], usage }) {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: Object.fromEntries(names.map((name) => [name, { type: 'string' }])),
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: usage })
    }
    const missing = names.filter((name) => !options[name])
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.`, {
            code: 'missing_arg',
            exitCode: 2,
            arg: missing[0],
            hint: usage,
        })
    }
    for (const name of files) {
        if (!existsSync(options[name])) {
            fail(`--${name} not found: ${options[name]}`, {
                code: 'invalid_arg',
                exitCode: 2,
                arg: name,
                value: options[name],
            })
        }
    }
    return options
}

// Creates an identity of the kind given with the API: a certificate for a new key, which save keeps. Apple allows few
// distribution certificates at once; when it refuses one, the error says so. save gets { id, sha1, name, team,
// serialNumber, expires, p12, password }, p12 being the .p12 with the key and the certificate, encrypted with
// password, a random one, and what it returns is returned. If anything fails after the certificate is made, save
// included, it is revoked, so that a failed run does not take one.
export async function issueIdentity(token, kind, save) {
    const { keyPem, requestPem } = createKeyAndRequest()
    const created = await api(token, 'POST', '/certificates', {
        type: 'certificates',
        attributes: {
            certificateType: IDENTITY_KINDS[kind].certificateType,
            csrContent: requestPem,
        },
    })
    try {
        const der = Buffer.from(created.attributes.certificateContent, 'base64')
        const { sha1, name, team, certificate } = readCertificate(der)
        const password = randomBytes(16).toString('hex')
        return await save({
            id: created.id,
            sha1,
            name,
            team,
            serialNumber: serialNumber(certificate.serialNumber),
            expires: certificate.validity.notAfter,
            p12: createP12(keyPem, certificate, password),
            password,
        })
    } catch (error) {
        await api(token, 'DELETE', `/certificates/${created.id}`).catch((revoke_error) =>
            emit('warn', {
                text: `The certificate ${created.id} could not be revoked: ${revoke_error.message}`,
                hint: `Revoke it in ${CERTIFICATES_URL}`,
            }),
        )
        throw error
    }
}

// Creates an identity as issueIdentity does, in a .p12 with its password next to it, in dir, as <SHA-1>.p12 and
// <SHA-1>.password. Returns { id, sha1, name, team, expires, p12, password }, p12 and password being the paths of the
// files.
export function createIdentity(token, kind, dir) {
    return issueIdentity(token, kind, async ({ id, sha1, name, team, expires, p12, password }) => {
        const p12_path = path.join(dir, `${sha1}.p12`)
        const password_path = path.join(dir, `${sha1}.password`)
        await writePrivate(p12_path, p12)
        await writePrivate(password_path, `${password}\n`)
        return { id, sha1, name, team, expires: expires.toISOString(), p12: p12_path, password: password_path }
    })
}
