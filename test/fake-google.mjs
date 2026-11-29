// Loaded with --import into a command, it stands for Google, so that the tests never ask the real one:
//
//   POST oauth2.googleapis.com/token   an access token for a JWT of a service account, or invalid_grant, as for a key
//                                      deleted in Google Cloud, with FAKE_GOOGLE_REJECT
//   POST <app>/edits                   an edit of the app com.example.game, or 404 Package not found for another; 403
//                                      as when the API is disabled with FAKE_GOOGLE_API_DISABLED, and as when the
//                                      service account was not invited with FAKE_GOOGLE_NO_PERMISSION, or when it is
//                                      not one of the emails of FAKE_GOOGLE_INVITED, separated by commas
//   GET <app>/edits/<id>/tracks        production with 5 completed, internal with 7 completed and 6, alpha with 6
//                                      rolling out to 20%, or none with FAKE_GOOGLE_NO_RELEASES
//   GET <app>/edits/<id>/bundles       version codes 5, 6, 7 and 8, or none with FAKE_GOOGLE_NO_RELEASES
//   POST upload/<app>/edits/<id>/bundles
//                                      the bundle of an .aab, whose bytes are "versionCode=<n>", 9 without it; 403 for
//                                      the version codes it has, and as for one signed with another key with
//                                      FAKE_GOOGLE_WRONG_KEY
//   PUT <app>/edits/<id>/tracks/<track>
//                                      the track with the releases given, or 400 for one not a draft with
//                                      FAKE_GOOGLE_DRAFT_APP, as for an app never published, and for a userFraction
//                                      out of 0 to 1, or of a release not inProgress, or one inProgress without it
//   POST <app>/edits/<id>:commit       commits it, or 400 with FAKE_GOOGLE_NOT_SENT unless changesNotSentForReview=true,
//                                      as for an app with managed publishing
//   DELETE <app>/edits/<id>            deletes it
//
// <app> is androidpublisher.googleapis.com/androidpublisher/v3/applications/<package name>. FAKE_GOOGLE_LOG is a file
// where each call to it is a line, "<method> <route>", with the JSON it sent after it for a PUT, and "UPLOAD <route>"
// for the bytes of a file. FAKE_GOOGLE_UNREACHABLE fails every call, as without a network. Any other URL goes to the real fetch. node --test
// also loads this file as a test file; it has no tests, and patches nothing without FAKE_GOOGLE.
import { appendFileSync } from 'node:fs'
import process from 'node:process'

const PACKAGE = 'com.example.game'
const TRACKS = [
    { track: 'production', releases: [{ name: '5 (1.0.0)', versionCodes: ['5'], status: 'completed' }] },
    {
        track: 'internal',
        releases: [
            { name: '1.1.0', versionCodes: ['7'], status: 'completed' },
            { name: '6 (1.1.0)', versionCodes: ['6'], status: 'draft' },
        ],
    },
    { track: 'alpha', releases: [{ name: '6 (1.1.0)', versionCodes: ['6'], status: 'inProgress', userFraction: 0.2 }] },
]

// What Google Play answers a call to an app, as its API does. upload: whether it is an upload of the bytes of a file,
// body. query: the parameters of its URL.
function play(method, route, token, { upload, body, query }) {
    const [, packageName, , edit, what, track] = route.split('/')
    if (process.env.FAKE_GOOGLE_API_DISABLED) {
        return answer(403, {
            error: {
                code: 403,
                message: 'Google Play Android Developer API has not been used in project 1234 before or it is disabled.',
                status: 'PERMISSION_DENIED',
                details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }],
            },
        })
    }
    const email = Buffer.from(token.split('.').at(-1), 'base64url').toString()
    const invited = process.env.FAKE_GOOGLE_INVITED?.split(',')
    if (process.env.FAKE_GOOGLE_NO_PERMISSION || (invited && !invited.includes(email))) {
        return answer(403, { error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } })
    }
    if (packageName !== PACKAGE) {
        return answer(404, { error: { code: 404, message: `Package not found: ${packageName}.`, status: 'NOT_FOUND' } })
    }
    const none = Boolean(process.env.FAKE_GOOGLE_NO_RELEASES)
    if (method === 'POST' && !edit) return answer(200, { id: 'EDIT1', expiryTimeSeconds: '1999999999' })
    if (upload && method === 'POST' && what === 'bundles') {
        const versionCode = Number(Buffer.from(body).toString().match(/versionCode=(\d+)/)?.[1] ?? 9)
        if ([5, 6, 7, 8].includes(versionCode)) {
            return answer(403, { error: { code: 403, message: `Version code ${versionCode} has already been used.`, status: 'PERMISSION_DENIED' } })
        }
        if (process.env.FAKE_GOOGLE_WRONG_KEY) {
            return answer(403, {
                error: {
                    code: 403,
                    message: 'The Android App Bundle was signed with the wrong key. Found: SHA1: AA:BB, expected: SHA1: CC:DD.',
                    status: 'PERMISSION_DENIED',
                },
            })
        }
        return answer(200, { versionCode, sha1: 'ab'.repeat(20), sha256: 'ab'.repeat(32) })
    }
    if (method === 'PUT' && what === 'tracks' && track) {
        const sent = JSON.parse(body)
        if (process.env.FAKE_GOOGLE_DRAFT_APP && sent.releases.some((release) => release.status !== 'draft')) {
            return answer(400, {
                error: { code: 400, message: 'Only releases with status draft may be created on draft app.', status: 'INVALID_ARGUMENT' },
            })
        }
        const fractionBad = (release) =>
            release.status === 'inProgress'
                ? !(release.userFraction > 0 && release.userFraction < 1)
                : release.userFraction !== undefined
        if (sent.releases.some(fractionBad)) {
            return answer(400, { error: { code: 400, message: 'Invalid userFraction.', status: 'INVALID_ARGUMENT' } })
        }
        return answer(200, { ...sent, track })
    }
    if (method === 'POST' && edit === 'EDIT1:commit') {
        if (process.env.FAKE_GOOGLE_NOT_SENT && query.get('changesNotSentForReview') !== 'true') {
            return answer(400, {
                error: {
                    code: 400,
                    message:
                        'Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true. Once committed, the changes in this edit can be sent for review from the Google Play Console UI.',
                    status: 'INVALID_ARGUMENT',
                },
            })
        }
        return answer(200, { id: 'EDIT1' })
    }
    if (method === 'DELETE' && edit && !what) return new Response(null, { status: 204 })
    if (method === 'GET' && what === 'tracks') return answer(200, { kind: 'androidpublisher#tracksListResponse', ...(none ? {} : { tracks: TRACKS }) })
    if (method === 'GET' && what === 'bundles') {
        return answer(200, {
            kind: 'androidpublisher#bundlesListResponse',
            ...(none ? {} : { bundles: [5, 6, 7, 8].map((versionCode) => ({ versionCode, sha256: 'ab'.repeat(32) })) }),
        })
    }
    return answer(404, { error: { code: 404, message: 'Not found', status: 'NOT_FOUND' } })
}

const answer = (status, body) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

if (process.env.FAKE_GOOGLE) {
    const real = globalThis.fetch
    globalThis.fetch = async (url, options = {}) => {
        const { hostname, pathname, search, searchParams } = new URL(url)
        if (hostname !== 'oauth2.googleapis.com' && hostname !== 'androidpublisher.googleapis.com') return real(url, options)
        if (process.env.FAKE_GOOGLE_UNREACHABLE) {
            throw new TypeError('fetch failed', { cause: new Error(`getaddrinfo ENOTFOUND ${hostname}`) })
        }
        if (hostname === 'androidpublisher.googleapis.com') {
            const upload = pathname.startsWith('/upload/')
            const route = pathname.replace(/^(\/upload)?\/androidpublisher\/v3\/applications/, '')
            const method = options.method ?? 'GET'
            const query = searchParams.get('uploadType') ? '' : search
            if (process.env.FAKE_GOOGLE_LOG) {
                const sent = method === 'PUT' ? ` ${options.body}` : ''
                appendFileSync(process.env.FAKE_GOOGLE_LOG, `${upload ? 'UPLOAD' : method} ${route}${query}${sent}\n`)
            }
            return play(method, route, options.headers?.Authorization ?? '', { upload, body: options.body, query: searchParams })
        }
        if (options.method !== 'POST' || pathname !== '/token') return answer(404, { error: 'not_found' })
        const params = new URLSearchParams(options.body)
        const [, payload] = (params.get('assertion') ?? '').split('.')
        const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString() || '{}')
        if (
            params.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' ||
            claims.aud !== 'https://oauth2.googleapis.com/token' ||
            !claims.iss ||
            !claims.scope
        ) {
            return answer(400, { error: 'invalid_request', error_description: 'Bad assertion.' })
        }
        if (process.env.FAKE_GOOGLE_REJECT) {
            return answer(400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' })
        }
        // The token says the service account it is of, which the calls to Google Play read.
        const access_token = `ya29.fake.${Buffer.from(claims.iss).toString('base64url')}`
        return answer(200, { access_token, expires_in: 3599, token_type: 'Bearer' })
    }
}
