// Lists the releases of an app in Google Play with publish/android/releases.mjs, which takes every path, so that a
// server runs it as it is, with a key of a Google service account that uno keeps.
import { fileURLToPath } from 'node:url'
import { savedServiceAccountKeys } from '../../lib/credentials.js'
import { fail, scriptResult, step } from '../../lib/output.js'

const RELEASES = fileURLToPath(new URL('../publish/android/releases.mjs', import.meta.url))
// What a key fails with when its service account does not see the app, which another key may.
const NOT_SEEN = ['app_missing', 'no_permission']

// The releases that Google Play has of the app of a package name, as releases.mjs gives them, with the email of the
// service account of the key that listed them: the key of serviceAccount, or else the first that uno keeps whose
// service account sees the app.
export async function listAndroid({ package: packageName, 'service-account': serviceAccount }) {
    const keys = savedServiceAccountKeys().filter((key) => !serviceAccount || key.email === serviceAccount)
    if (keys.length === 0) {
        fail('uno keeps no Google service account key, which lists the releases of the app.', {
            code: 'no_service_account_key',
            hint: 'Import one with uno credentials --platform android --type service-account-key --action import.',
        })
    }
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
