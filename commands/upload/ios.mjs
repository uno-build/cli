// Uploads an .ipa to App Store Connect with the scripts of publish/ios, which take every path, so that a server
// runs them as they are: upload.mjs, with the team key that uno keeps for the team of the .ipa, and, with wait,
// status.mjs, again and again, until Apple has processed the build.
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import process from 'node:process'
import { savedApiKeys } from '../../lib/credentials.js'
import { emit, fail, forward, scriptResult, step } from '../../lib/output.js'
import { keyWithTeam } from '../credentials/ios/api-key.mjs'
import { ipaInfo } from '../publish/ios/ipa.mjs'

const UPLOAD = fileURLToPath(new URL('../publish/ios/upload.mjs', import.meta.url))
const STATUS = fileURLToPath(new URL('../publish/ios/status.mjs', import.meta.url))
// How often status.mjs asks, in seconds, and for how long: Apple takes from minutes to half an hour, and does not know
// an upload for a while after it. UNO_UPLOAD_POLL_SECONDS changes how often, as the tests do.
const POLL_SECONDS = Number(process.env.UNO_UPLOAD_POLL_SECONDS) || 30
const UNKNOWN_FOR = 15 * 60 * 1000
const GIVE_UP_AFTER = 90 * 60 * 1000

// The key that uploads an .ipa of a team: the one of issuerId, or else the one kept for the team.
async function keyFor(team, issuerId) {
    const keys = savedApiKeys()
    if (issuerId) return keys.find((key) => key.issuerId === issuerId)
    for (const key of keys) {
        const found = await keyWithTeam(key).catch(() => key)
        if (found.teamId === team) return found
    }
    if (!team && keys.length === 1) return keys[0]
    fail(`uno keeps no App Store Connect API key of the team ${team ?? 'of the .ipa'}.`, {
        code: 'no_api_key',
        hint: 'Import the team key of that team with uno credentials --platform ios --type api-key --action import.',
    })
}

// Follows an upload with status.mjs until Apple has processed it: VALID, or its errors. Says each state it goes by.
async function waitForProcessing(key_args, delivery_id) {
    return step('Processing by Apple', async () => {
        const started = Date.now()
        let last
        for (;;) {
            await new Promise((resolve) => setTimeout(resolve, POLL_SECONDS * 1000))
            const { result, error } = await scriptResult(STATUS, [...key_args, '--delivery-id', delivery_id])
            const elapsed = Date.now() - started
            if (error) {
                // Apple does not know an upload for a while after it.
                if (elapsed < UNKNOWN_FOR) continue
                fail(`Apple does not say where the upload ${delivery_id} is: ${error.message}`, {
                    code: 'status_failed',
                    hint: 'Look for the build in TestFlight, in App Store Connect.',
                })
            }
            if (result.state !== last) emit('info', { text: `Apple: ${result.state ?? 'not known yet'}` })
            last = result.state
            if (result.errors.length > 0 || /FAILED|INVALID/i.test(result.state ?? '')) {
                fail('Apple did not take the build after processing it.', {
                    code: 'processing_failed',
                    errors: result.errors,
                })
            }
            if (/VALID|COMPLETE/i.test(result.state ?? '')) return result
            if (elapsed > GIVE_UP_AFTER) {
                fail('Apple has not processed the build after an hour and a half.', {
                    code: 'status_timeout',
                    hint: 'Look for it in TestFlight, in App Store Connect.',
                })
            }
        }
    })
}

// Uploads the .ipa, and with wait follows it until it is in TestFlight. Its result is the one of upload.mjs, with
// state, VALID once processed, when it waits.
export async function uploadIos({ file, 'issuer-id': issuerId, wait }) {
    if (process.platform !== 'darwin') {
        fail('Uploading an iOS app requires macOS with Xcode.', { code: 'unsupported' })
    }
    const ipa_path = path.resolve(file)
    const { team } = await ipaInfo(ipa_path)
    const key = await keyFor(team, issuerId)
    const key_args = ['--p8', key.file, '--issuer-id', key.issuerId, '--key-id', key.keyId]
    const uploaded = await forward(UPLOAD, [...key_args, '--ipa', ipa_path], {
        failure: 'The upload to App Store Connect failed.',
    })
    if (!wait) return uploaded
    if (!uploaded.deliveryId) {
        fail('altool gave no delivery id, which the status of the upload goes by.', {
            code: 'status_failed',
            hint: 'Look for the build in TestFlight, in App Store Connect.',
        })
    }
    const processed = await waitForProcessing(key_args, uploaded.deliveryId)
    return {
        ...uploaded,
        state: processed.state,
        message: 'Apple has processed the build: it is in TestFlight.',
    }
}
