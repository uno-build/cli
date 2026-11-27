// The team keys of App Store Connect that uno keeps, of the account and not of a project: each .p8 with its key id and
// the issuer id of its team, which create the certificates, the bundle ids and the profiles and upload to the App Store
// (see lib/apple.js). Only team keys, made in App Store Connect → Users and Access → Integrations → App Store Connect
// API → Team Keys: an individual key cannot use the provisioning endpoints of the API, and the keys of
// developer.apple.com (push, Sign in with Apple…) are not of the API at all, although their .p8 looks the same.
// Kept in ~/.uno/credentials/apple/api-keys (see lib/credentials.js) as <issuer id>.p8, a copy of the one imported,
// with <issuer id>.json, one for each team.
//
// None is ever written over: a team that has one fails with credentials_exist, until the one kept is removed.
import { createPrivateKey } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { api, createToken } from '../../../lib/apple.js'
import { API_KEYS_DIR, keptIn, savedApiKeys, writePrivate } from '../../../lib/credentials.js'
import { CommandError, fail } from '../../../lib/output.js'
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
    const info = { keyId, issuerId, created: new Date().toISOString() }
    await writePrivate(p8, readFileSync(source))
    await writePrivate(p8.replace(/\.p8$/, '.json'), `${JSON.stringify(info, null, 4)}\n`)
    return { file: p8, ...info }
}

// The keys kept, the ones imported first first.
export function listApiKeys() {
    return { apiKeys: savedApiKeys() }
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
