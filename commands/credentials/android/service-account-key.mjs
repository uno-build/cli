// The keys of the Google service accounts that uno keeps, of the account and not of a project: each .json as Google
// Cloud writes it, which publishes to Google Play through the Google Play Android Developer API once its service
// account is invited in the Play Console (see lib/google.js). Kept in ~/.uno/credentials as a
// google.service-account-key (see lib/credentials.js): a copy of the .json, with the email of its service account,
// the Google Cloud project it is of, the id of the key and the unique id of its service account, which Google Cloud
// opens its page by, in its record, one for each service account.
//
// Import has Google exchange a token signed with it for an access token, so that a key deleted in Google Cloud is not
// kept; whether the service account may publish an app is up to the Play Console, which only an upload says.
//
// None is ever written over: a service account that has one fails with credentials_exist, until the one kept is
// removed.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
    addCredential,
    exportCredential,
    removeCredential,
    savedCredential,
    savedServiceAccountKeys,
} from '../../../lib/credentials.js'
import { accessToken, readServiceAccountKey } from '../../../lib/google.js'
import { fail } from '../../../lib/output.js'

// Imports the key of a service account, once Google takes it.
export async function importServiceAccountKey(file) {
    const data = readFileSync(path.resolve(file))
    const key = readServiceAccountKey(data.toString('utf8'), file)
    failIfKept(key.client_email)
    await accessToken(key)
    const record = await addCredential(
        'service-account-key',
        { email: key.client_email, projectId: key.project_id, keyId: key.private_key_id, clientId: key.client_id },
        data,
        (keys) => failIfKept(key.client_email, keys),
    )
    return describe(record)
}

// Fails when uno keeps a key of the service account of the email given, among the ones given, or the ones it keeps.
function failIfKept(email, keys = savedServiceAccountKeys()) {
    const kept = keys.find((key) => key.email === email)
    if (kept) {
        fail(`uno keeps a key of the service account ${email} already: ${kept.keyId}, ${kept.id}.`, {
            code: 'credentials_exist',
            hint: 'Remove it with --action remove --id, as --action list gives it, to import another.',
        })
    }
}

// A key as import and list give it: its record.
function describe({ file: _, ...record }) {
    return record
}

// The keys kept, the ones imported first first.
export function listServiceAccountKeys() {
    return { serviceAccountKeys: savedServiceAccountKeys().map(describe) }
}

const notFound = (id) =>
    fail(`uno keeps no Google service account key ${id}.`, {
        code: 'not_found',
        hint: 'uno credentials --platform android --type service-account-key --action list lists them.',
    })

// Writes a copy of a key into dir, as <project id>-<the first 12 digits of its id>.json, as Google Cloud names it,
// which import takes back as it is.
export async function exportServiceAccountKey(id, dir) {
    const saved = savedCredential('service-account-key', id) ?? notFound(id)
    return {
        ...describe(saved),
        ...(await exportCredential(saved, dir, `${saved.projectId}-${saved.keyId.slice(0, 12)}.json`)),
    }
}

// Removes a key for good, by its id.
export async function removeServiceAccountKey(id) {
    const removed = (await removeCredential('service-account-key', id)) ?? notFound(id)
    return { removed: describe(removed) }
}
