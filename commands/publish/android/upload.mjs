// Uploads an .aab to Google Play with the key of a Google service account, and releases it in a track: internal
// testing, closed testing (alpha), open testing (beta) or production, to all of its users, or as a draft, which the
// Play Console sends. The .aab has to be of the app of --package, which Google Play has, made once in the Play Console
// with its first .aab uploaded there by hand; signed with its upload key; and with a version code that the app does
// not have, which Google Play takes once.
//
// The API changes an app only through an edit: it opens one, uploads the .aab into it, makes the release of the track
// the one of the .aab, in place of the one the track had, and commits it. An edit that fails is deleted, and changes
// nothing. Google Play sends the changes for review itself, unless the app does not let the API, as with managed
// publishing: then they are committed without being sent, which the Play Console does.
//
// It runs anywhere, like the scripts of publish/ios, and prints NDJSON (see lib/output.js), whose result event has what
// it did.
//
// Usage: node commands/publish/android/upload.mjs --key <service account key .json> --package <package name>
//                                                 --aab <app.aab> --track <track> [--status completed|draft]
//
// Its result:
//   {
//     "app": { "packageName" }, "aab": "<path>", "versionCode": "8",
//     "track": "internal | alpha | beta | production | <a track of its own>", "status": "completed | draft",
//     "sentForReview": true, "message": "<what happened>"
//   }
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { accessToken, playApi, playUpload, readServiceAccountKey } from '../../../lib/google.js'
import { fail, run, step } from '../../../lib/output.js'

const USAGE =
    'Usage: node commands/publish/android/upload.mjs --key <service account key .json> --package <package name> ' +
    '--aab <app.aab> --track <track> [--status completed|draft]'
const STATUSES = ['completed', 'draft']
// The tracks of Google Play, as the Play Console names them.
const TRACK_NAMES = {
    production: 'production',
    beta: 'open testing',
    alpha: 'closed testing',
    internal: 'internal testing',
}

function parseOptions() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                key: { type: 'string' },
                package: { type: 'string' },
                aab: { type: 'string' },
                track: { type: 'string' },
                status: { type: 'string', default: 'completed' },
            },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    const missing = ['key', 'package', 'aab', 'track'].filter((name) => !options[name])
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.`, {
            code: 'missing_arg',
            exitCode: 2,
            arg: missing[0],
            hint: USAGE,
        })
    }
    if (!STATUSES.includes(options.status)) {
        fail(`--status is ${STATUSES.join(' or ')}, not ${options.status}.`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'status',
            value: options.status,
        })
    }
    return options
}

// A file of an option, or a usage error when it cannot be read.
function readOption(options, name) {
    try {
        return readFileSync(path.resolve(options[name]))
    } catch {
        fail(`--${name} not found: ${options[name]}`, { code: 'invalid_arg', exitCode: 2, arg: name, value: options[name] })
    }
}

// What a release is once committed, as the result says it.
function messageOf({ status, track, sentForReview }) {
    const name = TRACK_NAMES[track] ?? `the track ${track}`
    if (status === 'draft') return `It is a draft in ${name}: send it from the Play Console.`
    if (!sentForReview) {
        return `It is in ${name}, but its changes are not sent for review: send them from the Play Console, in Publishing overview.`
    }
    return track === 'internal' ? `It is in ${name}: its testers get it in minutes.` : `It is in ${name}.`
}

async function main() {
    const options = parseOptions()
    const key = readServiceAccountKey(readOption(options, 'key').toString('utf8'), options.key)
    const aab = path.resolve(options.aab)
    if (!aab.endsWith('.aab')) {
        fail(`Not an .aab file: ${options.aab}`, { code: 'invalid_arg', exitCode: 2, arg: 'aab', value: options.aab })
    }
    const data = readOption(options, 'aab')
    const token = await accessToken(key)
    const app = `/${encodeURIComponent(options.package)}`
    const edit = await playApi(token, 'POST', `${app}/edits`, { key, body: {} })
    const at = `${app}/edits/${edit.id}`
    let committed = false
    try {
        const size = `${(data.length / 1_000_000).toFixed(1)} MB`
        const bundle = await step(`Uploading ${path.basename(aab)} to Google Play (${size})`, () =>
            playUpload(token, `${at}/bundles`, data, { key }),
        )
        const versionCode = String(bundle.versionCode)
        const { track, status } = options
        let sentForReview = true
        await step(`Releasing ${versionCode} in ${TRACK_NAMES[track] ?? track}`, async () => {
            await playApi(token, 'PUT', `${at}/tracks/${encodeURIComponent(track)}`, {
                key,
                body: { track, releases: [{ versionCodes: [versionCode], status }] },
            })
            try {
                await playApi(token, 'POST', `${at}:commit`, { key })
            } catch (error) {
                if (error.code !== 'not_sent_for_review') throw error
                await playApi(token, 'POST', `${at}:commit?changesNotSentForReview=true`, { key })
                sentForReview = false
            }
        })
        committed = true
        return {
            app: { packageName: options.package },
            aab,
            versionCode,
            track,
            status,
            sentForReview,
            message: messageOf({ status, track, sentForReview }),
        }
    } finally {
        // An edit not committed changes nothing: deleted, or else left to expire.
        if (!committed) await playApi(token, 'DELETE', at, { key }).catch(() => {})
    }
}

// Only when it is run, like the scripts of publish/ios.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(main)
