// Creates, with an App Store Connect key, the App Store provisioning profile of an app: for its
// bundle id, which it registers in the team when it is not there, and for the certificate of the
// .p12 of the team, made by certificate.mjs. An app needs one, made when the app is new and
// again when it stops being valid: when it expires, when the certificate changes, or when the app
// gets a capability, such as push notifications.
//
// It knows nothing of where credentials are kept, nor whether there is a profile already: each
// run makes the profile again, and the command that runs it decides when. The one it made before
// for the same app and certificate, which has the same name, is deleted first, so that profiles do
// not pile up in the team. It writes the profile into --output, and prints what it made as JSON on
// stdout; its errors go to stderr. It runs on any system.
//
// Usage: node commands/publish/ios/profile.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id>
//                                              --bundle-id <id> --p12 <file.p12> --password <file>
//                                              --output <dir>
//
// Prints:
//   {
//     "team": "<team id>",
//     "bundleId": { "identifier": "<bundle id>", "registered": true|false },
//     "certificate": { "id", "sha1" },
//     "profile": { "id", "name", "uuid", "expires", "path" }
//   }
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fail, run } from '../../../lib/args.js'
import { api, createToken, ensureBundleId } from '../../credentials/apple.mjs'
import { parseOptions, readCertificate, readP12, serialNumber, writePrivate } from './identity.mjs'

const USAGE =
    'Usage: node commands/publish/ios/profile.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id> --bundle-id <id> --p12 <file.p12> --password <file> --output <dir>'

// The distribution certificate of the team with that serial number, or a failure when there is
// none: it was revoked, it expired, or it is of another team.
async function findCertificate(token, serial_number) {
    const certificates = await api(
        token,
        'GET',
        '/certificates?filter[certificateType]=DISTRIBUTION&limit=200',
    )
    const found = certificates.find(
        (certificate) => serialNumber(certificate.attributes.serialNumber ?? '') === serial_number,
    )
    if (!found) {
        fail(
            'The certificate of the .p12 is not a distribution certificate of the team: it was revoked, it expired, or it is of another team.',
        )
    }
    return found
}

async function main() {
    const options = parseOptions(
        ['p8', 'issuer-id', 'key-id', 'bundle-id', 'p12', 'password', 'output'],
        { files: ['p8', 'p12', 'password'], usage: USAGE },
    )
    const bundle_id = options['bundle-id']
    const token = createToken({
        keyId: options['key-id'],
        issuerId: options['issuer-id'],
        keyPath: path.resolve(options.p8),
    })

    // The .p12 is opened first, so that a wrong password fails before anything is asked to Apple.
    const password = (await readFile(options.password, 'utf8')).trim()
    const { serialNumber: serial_number } = readP12(await readFile(options.p12), password)

    // Nothing to show: the JSON is the output.
    const quiet = (_text, task) => task()
    const { resource: bundle_resource, registered } = await ensureBundleId(token, bundle_id, {
        spinner: quiet,
    })
    const certificate = await findCertificate(token, serial_number)
    const { sha1, team } = readCertificate(
        Buffer.from(certificate.attributes.certificateContent, 'base64'),
    )

    // The name says which certificate it is for: a new certificate makes a profile of its own.
    const name = `uno ${bundle_id} app store ${certificate.id}`
    for (const old of await api(
        token,
        'GET',
        `/profiles?filter[name]=${encodeURIComponent(name)}&limit=200`,
    )) {
        // The filter also matches names that only contain it.
        if (old.attributes.name === name) await api(token, 'DELETE', `/profiles/${old.id}`)
    }
    const profile = await api(token, 'POST', '/profiles', {
        type: 'profiles',
        attributes: { name, profileType: 'IOS_APP_STORE' },
        relationships: {
            bundleId: { data: { type: 'bundleIds', id: bundle_resource.id } },
            certificates: { data: [{ type: 'certificates', id: certificate.id }] },
        },
    })

    const output_dir = path.resolve(options.output)
    await mkdir(output_dir, { recursive: true })
    const profile_path = path.join(output_dir, `${bundle_id}.mobileprovision`)
    await writePrivate(profile_path, Buffer.from(profile.attributes.profileContent, 'base64'))

    const result = {
        team,
        bundleId: { identifier: bundle_id, registered },
        certificate: { id: certificate.id, sha1 },
        profile: {
            id: profile.id,
            name,
            uuid: profile.attributes.uuid,
            expires: profile.attributes.expirationDate,
            path: profile_path,
        },
    }
    console.log(JSON.stringify(result, null, 4))
}

run(main)
