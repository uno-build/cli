// Creates, with an App Store Connect key, the identity a team signs all its iOS apps for the App
// Store with: an Apple Distribution certificate, with its private key in a .p12. A team needs one,
// made once and again when it expires, after a year; each app then gets its profile from
// profile.mjs. Apple allows two distribution certificates at once per team.
//
// It knows nothing of where credentials are kept, nor whether there is one already: each run
// creates a certificate, and the command that runs it decides when. It writes into --output the
// .p12 and its password, in a .password file next to it, which is where uno build looks for it,
// and prints NDJSON (see lib/output.js), whose result event has what it made. It runs on any
// system.
//
// If anything fails after the certificate is created, it is revoked, so that a failed run does
// not take one.
//
// Usage: node commands/publish/ios/certificate.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id>
//                                                  --key-id <id> --output <dir>
//
// Its result:
//   {
//     "team": "<team id>",
//     "certificate": { "id", "name", "sha1", "expires" },
//     "p12": "<path>", "password": "<path of the file with the password of the .p12>"
//   }
import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { emit, run } from '../../../lib/output.js'
import { api, createToken } from '../../../lib/apple.js'
import {
    createKeyAndRequest,
    createP12,
    parseOptions,
    readCertificate,
    writePrivate,
} from './identity.mjs'

const USAGE =
    'Usage: node commands/publish/ios/certificate.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id> --output <dir>'

// Revokes the certificate made in this run. If that fails too, it says which one is left.
async function revoke(token, certificate) {
    try {
        await api(token, 'DELETE', `/certificates/${certificate.id}`)
    } catch (error) {
        emit('warn', {
            text: `The certificate ${certificate.id} could not be revoked: ${error.message}`,
            hint: 'Revoke it in Certificates, Identifiers & Profiles.',
        })
    }
}

async function main() {
    const options = parseOptions(['p8', 'issuer-id', 'key-id', 'output'], {
        files: ['p8'],
        usage: USAGE,
    })
    const token = createToken({
        keyId: options['key-id'],
        issuerId: options['issuer-id'],
        keyPath: path.resolve(options.p8),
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

        const output_dir = path.resolve(options.output)
        await mkdir(output_dir, { recursive: true })
        const p12_path = path.join(output_dir, `${sha1}.p12`)
        const password_path = path.join(output_dir, `${sha1}.password`)
        await writePrivate(p12_path, createP12(keyPem, certificate, password))
        await writePrivate(password_path, `${password}\n`)

        const result = {
            team,
            certificate: { id: created.id, name, sha1, expires: created.attributes.expirationDate },
            p12: p12_path,
            password: password_path,
        }
        return result
    } catch (error) {
        await revoke(token, created)
        throw error
    }
}

run(main)
