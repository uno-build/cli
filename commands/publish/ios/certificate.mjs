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
import path from 'node:path'
import { run } from '../../../lib/output.js'
import { createToken } from '../../../lib/apple.js'
import { createIdentity } from '../../build/ios/credentials.mjs'
import { parseOptions } from './identity.mjs'

const USAGE =
    'Usage: node commands/publish/ios/certificate.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id> --output <dir>'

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
    const created = await createIdentity(token, 'distribution', path.resolve(options.output))
    return {
        team: created.team,
        certificate: {
            id: created.id,
            name: created.name,
            sha1: created.sha1,
            expires: created.expires,
        },
        p12: created.p12,
        password: created.password,
    }
}

run(main)
