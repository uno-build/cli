// The team keys of App Store Connect that uno keeps, of the account and not of a project: each .p8 with its key id and
// the issuer id of its team, which create the certificates, the bundle ids and the profiles and upload to the App Store
// (see lib/apple.js). Only team keys, made in App Store Connect → Users and Access → Integrations → App Store Connect
// API → Team Keys: an individual key cannot use the provisioning endpoints of the API, and the keys of
// developer.apple.com (push, Sign in with Apple…) are not of the API at all, although their .p8 looks the same.
// Kept in ~/.uno/credentials as an apple.api-key (see lib/credentials.js): a copy of the .p8, with its key id, the
// issuer id of its team and its team in its record, one for each team.
//
// The API has nothing that says the team of a key, so uno finds it in what the team has: the seed id of its bundle
// ids, which is the id of the team, or else the team of its certificates. Import keeps it, and list finds it for a key
// kept without it; a team that has neither is not known.
//
// None is ever written over: a team that has one fails with credentials_exist, until the one kept is removed.
import { createPrivateKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { api, createToken } from '../../../lib/apple.js'
import {
    addCredential,
    exportCredential,
    learnCredential,
    removeCredential,
    savedApiKeys,
    savedCredential,
} from '../../../lib/credentials.js'
import { CommandError, fail } from '../../../lib/output.js'
import { readCertificate } from '../../publish/ios/identity.mjs'

// What a .p8 has to be for the API: an EC key on P-256, which signs with ES256. It fails with what else it is.
function checkKey(source, file) {
    let key
    try {
        key = createPrivateKey(readFileSync(source, 'utf8'))
    } catch {
        fail(`${file} is not a private key.`, {
            code: 'invalid_key',
            hint: 'It is the AuthKey_<key id>.p8 that App Store Connect lets download once.',
        })
    }
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        fail(`${file} is not a key of App Store Connect: it is not an EC key on P-256.`, { code: 'invalid_key' })
    }
}

// Imports a team key of App Store Connect, once Apple takes it: a token signed with it reads the apps of the team.
export async function importApiKey(file, keyId, issuerId) {
    const source = path.resolve(file)
    failIfKept(issuerId)
    checkKey(source, file)
    try {
        await api(createToken({ keyId, issuerId, keyPath: source }), 'GET', '/apps?limit=1')
    } catch (error) {
        if (!(error instanceof CommandError) || error.code !== 'invalid_key') throw error
        fail(`App Store Connect did not take the key ${keyId} of the team ${issuerId}.`, {
            code: 'key_rejected',
            hint:
                'It has to be a team key of App Store Connect (Users and Access → Integrations → App Store Connect API → ' +
                'Team Keys), active, with its key id and the issuer id of that page: the keys of developer.apple.com ' +
                'and the individual keys are not.',
        })
    }
    const team = await findTeam(createToken({ keyId, issuerId, keyPath: source })).catch(() => undefined)
    const record = await addCredential('api-key', { keyId, issuerId, team: team ?? null }, readFileSync(source), (keys) =>
        failIfKept(issuerId, keys),
    )
    return describe(record)
}

// Fails when uno keeps the key of a team, by its issuer id, among the ones given, or the ones it keeps.
function failIfKept(issuerId, keys = savedApiKeys()) {
    const kept = keys.find((key) => key.issuerId === issuerId)
    if (kept) {
        fail(`uno keeps a key of the team ${issuerId} already: ${kept.keyId}, ${kept.id}.`, {
            code: 'credentials_exist',
            hint: 'Remove it with --action remove --id, as --action list gives it, to import another.',
        })
    }
}

// The id of the team of a key, from what the team has in Apple, or undefined when it has nothing that says it.
async function findTeam(token) {
    const bundles = await api(token, 'GET', '/bundleIds?limit=1&fields[bundleIds]=seedId')
    if (bundles[0]?.attributes.seedId) return bundles[0].attributes.seedId
    const [certificate] = await api(token, 'GET', '/certificates?limit=1&fields[certificates]=certificateContent')
    return certificate && readCertificate(Buffer.from(certificate.attributes.certificateContent, 'base64')).team
}

// A key kept with its team: the one kept with it, or else the one found, or given, as by the certificates already read
// with it, which is then kept with it. Without one, team stays null.
export async function keyWithTeam(key, { token, found } = {}) {
    if (key.team) return key
    const team = found ?? (await findTeam(token ?? createToken({ keyId: key.keyId, issuerId: key.issuerId, keyPath: key.file })))
    if (!team) return key
    await learnCredential(key.id, { team })
    return { ...key, team }
}

// A key as import and list give it: its record.
function describe({ file: _, ...record }) {
    return record
}

// The keys kept, the ones imported first first, with their team, found for the ones kept without it; one whose team
// cannot be found now, as without a network, has none.
export async function listApiKeys() {
    const keys = []
    for (const key of savedApiKeys()) keys.push(describe(await keyWithTeam(key).catch(() => key)))
    return { apiKeys: keys }
}

// Writes a copy of a key into dir, as AuthKey_<key id>.p8, as Apple names it, which import takes back with the issuer
// id of its team, which the .p8 does not have, and the result does.
export async function exportApiKey(id, dir) {
    const saved =
        savedCredential('api-key', id) ??
        fail(`uno keeps no App Store Connect key ${id}.`, {
            code: 'not_found',
            hint: 'uno credentials --platform ios --type api-key --action list lists them.',
        })
    return { ...describe(saved), ...(await exportCredential(saved, dir, `AuthKey_${saved.keyId}.p8`)) }
}

// Removes a key for good, by its id.
export async function removeApiKey(id) {
    const removed = await removeCredential('api-key', id)
    if (!removed) {
        fail(`uno keeps no App Store Connect key ${id}.`, {
            code: 'not_found',
            hint: 'uno credentials --platform ios --type api-key --action list lists them.',
        })
    }
    return { removed: describe(removed) }
}
