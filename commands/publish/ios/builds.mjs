// Lists the builds of an app that are uploaded to App Store Connect, the newest first, with an App Store Connect key:
// where each one is, from processed by Apple to TestFlight and the App Store. It asks the API once, which needs no
// Xcode, so it runs anywhere. An upload shows here once Apple starts to process it, a few minutes after it.
//
// It prints NDJSON (see lib/output.js), whose result event has the app and its builds of iOS.
//
// Usage: node commands/publish/ios/builds.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id>
//                                             --bundle-id <id> [--limit <n>]
//
// Its result:
//   {
//     "app": { "id", "name", "bundleId" },
//     "builds": [{
//       "id", "version": "1.0.0", "buildNumber": "7", "uploaded": "<ISO date>", "expires": "<ISO date>",
//       "expired": false, "processing": "PROCESSING | VALID | INVALID | FAILED",
//       "testflight": { "internal": "<internalBuildState>", "external": "<externalBuildState>" } | null,
//       "appStore": { "version": "1.0.0", "state": "<appVersionState>" } | null,
//       "url": "<the build in App Store Connect>"
//     }]
//   }
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { api, apiDocument, createToken } from '../../../lib/apple.js'
import { fail, run } from '../../../lib/output.js'

const USAGE =
    'Usage: node commands/publish/ios/builds.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id> --bundle-id <id> [--limit <n>]'
// The most the API gives in one answer.
const MAX_LIMIT = 200

function parseOptions() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                p8: { type: 'string' },
                'issuer-id': { type: 'string' },
                'key-id': { type: 'string' },
                'bundle-id': { type: 'string' },
                limit: { type: 'string', default: '50' },
            },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    const missing = ['p8', 'issuer-id', 'key-id', 'bundle-id'].filter((name) => !options[name])
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.`, {
            code: 'missing_arg',
            exitCode: 2,
            arg: missing[0],
            hint: USAGE,
        })
    }
    if (!existsSync(options.p8)) {
        fail(`--p8 not found: ${options.p8}`, { code: 'invalid_arg', exitCode: 2, arg: 'p8', value: options.p8 })
    }
    const limit = Number(options.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        fail(`--limit must be a whole number from 1 to ${MAX_LIMIT}: ${options.limit}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'limit',
            value: options.limit,
        })
    }
    return { ...options, limit }
}

// A build of the answer as the result has it, with the resources it refers to, which the answer includes.
function buildOf(build, included, app) {
    const related = (name) => {
        const ref = build.relationships?.[name]?.data
        return ref && included.find((resource) => resource.type === ref.type && resource.id === ref.id)
    }
    const pre_release = related('preReleaseVersion')
    const beta = related('buildBetaDetail')
    const store_version = related('appStoreVersion')
    return {
        id: build.id,
        version: pre_release?.attributes?.version ?? null,
        buildNumber: build.attributes.version,
        uploaded: build.attributes.uploadedDate ?? null,
        expires: build.attributes.expirationDate ?? null,
        expired: Boolean(build.attributes.expired),
        processing: build.attributes.processingState ?? null,
        testflight: beta
            ? { internal: beta.attributes.internalBuildState ?? null, external: beta.attributes.externalBuildState ?? null }
            : null,
        appStore: store_version
            ? {
                  version: store_version.attributes.versionString,
                  // appStoreState is the older name of the state, which Apple still gives.
                  state: store_version.attributes.appVersionState ?? store_version.attributes.appStoreState ?? null,
              }
            : null,
        url: `https://appstoreconnect.apple.com/apps/${app.id}/testflight/ios/${build.id}`,
    }
}

async function main() {
    const options = parseOptions()
    const token = createToken({
        keyId: options['key-id'],
        issuerId: options['issuer-id'],
        keyPath: path.resolve(options.p8),
    })
    const bundle_id = options['bundle-id']
    const [app] = await api(
        token,
        'GET',
        `/apps?filter[bundleId]=${encodeURIComponent(bundle_id)}&fields[apps]=bundleId,name&limit=1`,
    )
    if (!app) {
        fail(`App Store Connect has no app ${bundle_id}.`, {
            code: 'app_missing',
            hint: `Create it once in https://appstoreconnect.apple.com/apps, with + → New App and the bundle id ${bundle_id}: the API cannot.`,
        })
    }
    const answer = await apiDocument(
        token,
        'GET',
        `/builds?filter[app]=${app.id}&filter[preReleaseVersion.platform]=IOS&sort=-uploadedDate&limit=${options.limit}` +
            '&include=preReleaseVersion,buildBetaDetail,appStoreVersion' +
            '&fields[builds]=version,uploadedDate,expirationDate,expired,processingState,preReleaseVersion,buildBetaDetail,appStoreVersion' +
            '&fields[preReleaseVersions]=version' +
            '&fields[buildBetaDetails]=internalBuildState,externalBuildState' +
            '&fields[appStoreVersions]=versionString,appVersionState,appStoreState',
    )
    const included = answer?.included ?? []
    return {
        app: { id: app.id, name: app.attributes.name, bundleId: app.attributes.bundleId },
        builds: (answer?.data ?? []).map((build) => buildOf(build, included, app)),
    }
}

// Only when it is run, like the other scripts of publish/ios.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(main)
