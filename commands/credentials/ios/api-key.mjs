// The team keys of App Store Connect that uno keeps, of the account and not of a project: each .p8 with its key id and
// the issuer id of its team, which create the certificates, the bundle ids and the profiles and upload to the App Store
// (see lib/apple.js). Only team keys, made in App Store Connect → Users and Access → Integrations → App Store Connect
// API → Team Keys: an individual key cannot use the provisioning endpoints of the API, and the keys of
// developer.apple.com (push, Sign in with Apple…) are not of the API at all, although their .p8 looks the same.
// Kept in ~/.uno/credentials/apple/api-keys (see lib/credentials.js) as <issuer id>.p8, a copy of the one imported,
// with <issuer id>.json, one for each team.
//
// The API has nothing that says the team of a key, so uno finds it in what the team has: the seed id of its bundle
// ids, which is the id of the team, or else the team of its certificates. Import keeps it, and list finds it for a key
// kept without it; a team that has neither is not known.
//
// None is ever written over: a team that has one fails with credentials_exist, until the one kept is removed.
import { createPrivateKey } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { api, createToken } from '../../../lib/apple.js'
import { API_KEYS_DIR, keptIn, savedApiKeys, writePrivate } from '../../../lib/credentials.js'
import { CommandError, fail } from '../../../lib/output.js'
import { readCertificate } from '../../publish/ios/identity.mjs'
import { homePath } from '../../build/native.mjs'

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
    const p8 = path.join(API_KEYS_DIR, `${issuerId}.p8`)
    if (existsSync(p8)) {
        fail(`uno keeps a key of the team ${issuerId} already: ${homePath(p8)}.`, {
            code: 'credentials_exist',
            hint: 'Remove it with --action remove --key-path, as --action list gives it, to import another.',
        })
    }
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
    const teamId = await findTeam(createToken({ keyId, issuerId, keyPath: source })).catch(() => undefined)
    const info = { keyId, issuerId, created: new Date().toISOString(), ...(teamId ? { teamId } : {}) }
    await writePrivate(p8, readFileSync(source))
    await writePrivate(p8.replace(/\.p8$/, '.json'), `${JSON.stringify(info, null, 4)}\n`)
    return describe({ file: p8, ...info })
}

// The id of the team of a key, from what the team has in Apple, or undefined when it has nothing that says it.
async function findTeam(token) {
    const bundles = await api(token, 'GET', '/bundleIds?limit=1&fields[bundleIds]=seedId')
    if (bundles[0]?.attributes.seedId) return bundles[0].attributes.seedId
    const [certificate] = await api(token, 'GET', '/certificates?limit=1&fields[certificates]=certificateContent')
    return certificate && readCertificate(Buffer.from(certificate.attributes.certificateContent, 'base64')).team
}

// The team of a key kept, { teamId, ...the key }: the one kept with it, or else the one found, or given, as by the
// certificates already read with it, which is then kept with it. Without one, teamId is undefined.
export async function keyWithTeam(key, { token, found } = {}) {
    if (key.teamId) return key
    const teamId = found ?? (await findTeam(token ?? createToken({ keyId: key.keyId, issuerId: key.issuerId, keyPath: key.file })))
    if (!teamId) return key
    const { file, ...info } = key
    await writePrivate(file.replace(/\.p8$/, '.json'), `${JSON.stringify({ ...info, teamId }, null, 4)}\n`)
    return { ...key, teamId }
}

// A key as import and list give it, with its team, or null when it is not known.
function describe(key) {
    return { ...key, teamId: key.teamId ?? null }
}

// The keys kept, the ones imported first first, with their team, found for the ones kept without it; one whose team
// cannot be found now, as without a network, has none.
export async function listApiKeys() {
    const keys = []
    for (const key of savedApiKeys()) keys.push(describe(await keyWithTeam(key).catch(() => key)))
    return { apiKeys: keys }
}

// Removes a key for good, by the path uno keeps it at.
export async function removeApiKey(file) {
    const p8 = path.resolve(file)
    if (!keptIn(p8, API_KEYS_DIR, '.p8')) {
        fail(`${file} is not an App Store Connect key that uno keeps.`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'key-path',
            hint: `They are the .p8 in ${homePath(API_KEYS_DIR)}, which --action list gives.`,
        })
    }
    if (!existsSync(p8)) fail(`uno keeps no App Store Connect key ${homePath(p8)}.`, { code: 'not_found' })
    await rm(p8, { force: true })
    await rm(p8.replace(/\.p8$/, '.json'), { force: true })
    return { removed: p8 }
}
