// Uploads an .aab to Google Play, and lists the releases of an app there, with the scripts of publish/android, which
// take every path, so that a server runs them as they are: upload.mjs and releases.mjs, with a key of a Google service
// account that uno keeps.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { savedServiceAccountKeys } from '../../lib/credentials.js'
import { fail, forward, scriptResult, step } from '../../lib/output.js'

const UPLOAD = fileURLToPath(new URL('../publish/android/upload.mjs', import.meta.url))
const RELEASES = fileURLToPath(new URL('../publish/android/releases.mjs', import.meta.url))
// The keys kept: the one of the service account of the email given, or else all of them. Fails without any, saying
// what it is for.
function keysOf(serviceAccount, what) {
    const keys = savedServiceAccountKeys().filter((key) => !serviceAccount || key.email === serviceAccount)
    if (keys.length === 0) {
        fail(`uno keeps no Google service account key, which ${what}.`, {
            code: 'no_service_account_key',
            hint: 'Import one with uno credentials --platform android --type service-account-key --action import.',
        })
    }
    return keys
}

// What a key fails with when its service account does not see the app, which another key may.
const NOT_SEEN = ['app_missing', 'no_permission']

// The releases that Google Play has of the app of a package name, as releases.mjs gives them, with the email of the
// service account of the key that listed them: the key of serviceAccount, or else the first that uno keeps whose
// service account sees the app.
export async function listAndroid({ package: packageName, 'service-account': serviceAccount }) {
    const keys = keysOf(serviceAccount, 'lists the releases of the app')
    return step('Asking Google Play', async () => {
        let unseen
        for (const key of keys) {
            const { result, error } = await scriptResult(RELEASES, ['--key', key.file, '--package', packageName], {
                passOn: true,
            })
            if (!error) return { ...result, serviceAccount: key.email }
            const { type: _, message, ...details } = error
            if (!NOT_SEEN.includes(error.code)) fail(message, details)
            unseen = error
        }
        if (keys.length === 1) {
            const { type: _, message, ...details } = unseen
            fail(message, details)
        }
        fail(`No service account of the keys that uno keeps sees the app ${packageName} in Google Play.`, {
            code: unseen.code,
            hint: unseen.hint,
        })
    })
}

// Uploads an .aab to Google Play and releases it in a track, as upload.mjs does, with the key of serviceAccount, or
// else the one kept, or with several, the first whose service account sees the app, which listing its releases says
// before a long upload. Its result is the one of upload.mjs, with the email of the service account.
export async function uploadAndroid({ file, package: packageName, track, status, rollout, 'service-account': serviceAccount }) {
    const keys = keysOf(serviceAccount, 'uploads the .aab')
    const email = keys.length === 1 ? keys[0].email : (await listAndroid({ package: packageName })).serviceAccount
    const key = keys.find((one) => one.email === email)
    const uploaded = await forward(
        UPLOAD,
        [
            ...['--key', key.file, '--package', packageName, '--aab', path.resolve(file), '--track', track],
            ...['--status', status, ...(rollout === undefined ? [] : ['--rollout', rollout])],
        ],
        { failure: 'The upload to Google Play failed.' },
    )
    return { ...uploaded, serviceAccount: key.email }
}
