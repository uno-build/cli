// Creates, with an App Store Connect key, what signs an iOS app for the App Store: an Apple
// Distribution certificate, with its private key in a .p12, and an App Store provisioning profile
// for the bundle id given, which it registers in the team when it is not there.
//
// It knows nothing of where credentials are kept, nor whether there are some already: each run
// creates a new certificate and a new profile, and the command that runs it decides when. It
// writes into --output the .p12, with its password in a .password file next to it, as uno
// credentials keeps them, and the profile; and prints what it made as JSON on stdout. Its errors
// go to stderr. The key, the certificate request and the .p12 are made with node:crypto and
// node-forge, and the rest is the API, so it runs on any system, not only on macOS.
//
// Apple allows a few distribution certificates per team: if anything fails after the certificate
// is created, it is revoked, so that a failed run does not take one.
//
// Usage: node commands/publish/ios-prepare.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id>
//                                           --bundle-id <id> --output <dir>
//
// Prints:
//   {
//     "team": "<team id>",
//     "bundleId": { "identifier": "<bundle id>", "registered": true|false },
//     "certificate": { "id", "name", "sha1", "expires" },
//     "p12": "<path>", "password": "<path of the file with the password of the .p12>",
//     "profile": { "id", "name", "uuid", "expires", "path" }
//   }
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import forge from 'node-forge'
import { fail, run } from '../../lib/args.js'
import { api, createToken, ensureBundleId } from '../credentials/apple.mjs'

const USAGE =
    'Usage: node commands/publish/ios-prepare.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id> --bundle-id <id> --output <dir>'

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

// Writes a file only its owner can read: with the .p12 and its password, anyone signs as the team.
async function writePrivate(file, data) {
    await writeFile(file, data, { mode: 0o600 })
    await chmod(file, 0o600)
}

// Revokes the certificate made in this run. If that fails too, it says which one is left.
async function revoke(token, certificate) {
    try {
        await api(token, 'DELETE', `/certificates/${certificate.id}`)
    } catch (error) {
        console.error(
            `The certificate ${certificate.id} could not be revoked: revoke it in Certificates, Identifiers & Profiles. ${error.message}`,
        )
    }
}

function parseOptions() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                p8: { type: 'string' },
                'issuer-id': { type: 'string' },
                'key-id': { type: 'string' },
                'bundle-id': { type: 'string' },
                output: { type: 'string' },
            },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
    const missing = ['p8', 'issuer-id', 'key-id', 'bundle-id', 'output'].filter(
        (name) => !options[name],
    )
    if (missing.length > 0)
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.\n${USAGE}`)
    if (!existsSync(options.p8)) fail(`App Store Connect key not found: ${options.p8}`)
    return options
}

async function main() {
    const options = parseOptions()
    const bundle_id = options['bundle-id']
    const output_dir = path.resolve(options.output)
    const token = createToken({
        keyId: options['key-id'],
        issuerId: options['issuer-id'],
        keyPath: path.resolve(options.p8),
    })
    // Nothing to show: the JSON is the output.
    const quiet = (_text, task) => task()

    // First, so that a bundle id taken by another team fails before a certificate is made.
    const { resource: bundle_resource, registered } = await ensureBundleId(token, bundle_id, {
        spinner: quiet,
    })

    const { keyPem, requestPem } = createKeyAndRequest()
    const created = await api(token, 'POST', '/certificates', {
        type: 'certificates',
        attributes: { certificateType: 'DISTRIBUTION', csrContent: requestPem },
    })
    try {
        const der = Buffer.from(created.attributes.certificateContent, 'base64')
        const { sha1, name, team, certificate } = readCertificate(der)
        const password = randomBytes(16).toString('hex')

        // The name says which certificate it is for: profile names are unique in the team.
        const profile_name = `uno ${bundle_id} app store ${created.id}`
        const profile = await api(token, 'POST', '/profiles', {
            type: 'profiles',
            attributes: { name: profile_name, profileType: 'IOS_APP_STORE' },
            relationships: {
                bundleId: { data: { type: 'bundleIds', id: bundle_resource.id } },
                certificates: { data: [{ type: 'certificates', id: created.id }] },
            },
        })

        await mkdir(output_dir, { recursive: true })
        const p12_path = path.join(output_dir, `${sha1}.p12`)
        const password_path = path.join(output_dir, `${sha1}.password`)
        const profile_path = path.join(output_dir, `${bundle_id}.mobileprovision`)
        await writePrivate(p12_path, createP12(keyPem, certificate, password))
        await writePrivate(password_path, `${password}\n`)
        await writePrivate(profile_path, Buffer.from(profile.attributes.profileContent, 'base64'))

        const result = {
            team,
            bundleId: { identifier: bundle_id, registered },
            certificate: {
                id: created.id,
                name,
                sha1,
                expires: created.attributes.expirationDate,
            },
            p12: p12_path,
            password: password_path,
            profile: {
                id: profile.id,
                name: profile_name,
                uuid: profile.attributes.uuid,
                expires: profile.attributes.expirationDate,
                path: profile_path,
            },
        }
        console.log(JSON.stringify(result, null, 4))
    } catch (error) {
        await revoke(token, created)
        throw error
    }
}

// Only when it is run: the tests import its functions.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(main)
