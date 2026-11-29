// Lists the releases of an app in Google Play, with the key of a Google service account: those of each track, from
// internal testing to production, the newest first, with where each one is, and the version codes of the .aab files
// uploaded, which Google Play takes once each. It runs anywhere, like the scripts of publish/ios.
//
// The API reads an app only in an edit: it opens one, reads the tracks and the bundles in it, and deletes it, without
// committing it, so that nothing changes in Google Play.
//
// It prints NDJSON (see lib/output.js), whose result event has the app and its releases.
//
// Usage: node commands/publish/android/releases.mjs --key <service account key .json> --package <package name>
//
// Its result:
//   {
//     "app": { "packageName" },
//     "releases": [{
//       "track": "production | beta | alpha | internal | <a track of its own>", "name": "<of the release>",
//       "versionCodes": ["7"], "status": "completed | inProgress | halted | draft", "userFraction": 0.2 | null
//     }],
//     "versionCodes": ["8", "7"]
//   }
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { accessToken, playApi, readServiceAccountKey } from '../../../lib/google.js'
import { fail, run } from '../../../lib/output.js'

const USAGE = 'Usage: node commands/publish/android/releases.mjs --key <service account key .json> --package <package name>'

// The tracks of Google Play, in the order a release goes through them backwards: production, open testing, closed
// testing and internal testing. Others, like the closed tracks of their own, go after them.
const TRACKS = ['production', 'beta', 'alpha', 'internal']

function parseOptions() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: { key: { type: 'string' }, package: { type: 'string' } },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    const missing = ['key', 'package'].filter((name) => !options[name])
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.`, {
            code: 'missing_arg',
            exitCode: 2,
            arg: missing[0],
            hint: USAGE,
        })
    }
    return options
}

// The highest version code of a release, which orders them, or -1 without any.
const newest = (release) => Math.max(-1, ...release.versionCodes.map(Number))
const trackOrder = (track) => (TRACKS.includes(track) ? TRACKS.indexOf(track) : TRACKS.length)

async function main() {
    const options = parseOptions()
    let text
    try {
        text = readFileSync(path.resolve(options.key), 'utf8')
    } catch {
        fail(`--key not found: ${options.key}`, { code: 'invalid_arg', exitCode: 2, arg: 'key', value: options.key })
    }
    const key = readServiceAccountKey(text, options.key)
    const token = await accessToken(key)
    const app = `/${encodeURIComponent(options.package)}`
    const edit = await playApi(token, 'POST', `${app}/edits`, { key, body: {} })
    try {
        const { tracks = [] } = (await playApi(token, 'GET', `${app}/edits/${edit.id}/tracks`, { key })) ?? {}
        const { bundles = [] } = (await playApi(token, 'GET', `${app}/edits/${edit.id}/bundles`, { key })) ?? {}
        const releases = tracks
            .flatMap(({ track, releases = [] }) =>
                releases.map((release) => ({
                    track,
                    name: release.name ?? null,
                    versionCodes: (release.versionCodes ?? []).map(String),
                    status: release.status ?? null,
                    userFraction: release.userFraction ?? null,
                })),
            )
            .sort((a, b) => newest(b) - newest(a) || trackOrder(a.track) - trackOrder(b.track))
        return {
            app: { packageName: options.package },
            releases,
            versionCodes: bundles.map((bundle) => String(bundle.versionCode)).sort((a, b) => Number(b) - Number(a)),
        }
    } finally {
        // The edit is not committed: deleted, or else left to expire, it changes nothing.
        await playApi(token, 'DELETE', `${app}/edits/${edit.id}`, { key }).catch(() => {})
    }
}

// Only when it is run, like the scripts of publish/ios.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(main)
