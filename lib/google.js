// Google, for publishing to Google Play: the key of a service account, a .json that Google Cloud lets download once
// (IAM & Admin → Service Accounts → Keys), which the Google Play Android Developer API takes once the service account
// is invited in the Play Console (Users and permissions). Each run signs a token with its private key locally and has
// Google exchange it for an access token of the API; the key never leaves the machine. uno credentials keeps them
// (see commands/credentials/android/service-account-key.mjs).
import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { emit, fail } from './output.js'

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
// What the access token is for: the Google Play Android Developer API, and nothing else.
export const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher'

// What a service account key has to be, as Google Cloud writes it: { type: 'service_account', project_id,
// private_key_id, private_key, client_email, client_id, ... }, its private key an RSA one. Returns it, or fails with invalid_key
// and what else it is. file: its name, for the messages.
export function readServiceAccountKey(text, file) {
    let key
    try {
        key = JSON.parse(text)
    } catch {}
    const hint =
        'It is the .json that Google Cloud lets download once, in IAM & Admin → Service Accounts → Keys → Add key → ' +
        'Create new key → JSON.'
    if (!key || typeof key !== 'object' || key.type !== 'service_account') {
        fail(`${file} is not the key of a Google service account.`, { code: 'invalid_key', hint })
    }
    for (const field of ['project_id', 'private_key_id', 'private_key', 'client_email', 'client_id']) {
        if (typeof key[field] !== 'string' || !key[field]) {
            fail(`${file} is not the key of a Google service account: it has no ${field}.`, { code: 'invalid_key', hint })
        }
    }
    let privateKey
    try {
        privateKey = createPrivateKey(key.private_key)
    } catch {}
    if (privateKey?.asymmetricKeyType !== 'rsa') {
        fail(`${file} is not the key of a Google service account: its private_key is not an RSA key.`, {
            code: 'invalid_key',
            hint,
        })
    }
    return key
}

// An access token of the scope given for a service account key, as readServiceAccountKey gives it: a JWT signed with
// its private key, which Google exchanges for one. A key Google does not take, as one deleted in Google Cloud or of a
// service account disabled, fails with key_rejected, and Google out of reach with api_failed.
export async function accessToken(key, scope = ANDROID_PUBLISHER_SCOPE) {
    const base64url = (value) => Buffer.from(value).toString('base64url')
    const issued_at = Math.floor(Date.now() / 1000)
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: key.private_key_id }))
    const payload = base64url(
        JSON.stringify({ iss: key.client_email, scope, aud: TOKEN_URL, iat: issued_at, exp: issued_at + 3600 }),
    )
    const signature = sign('sha256', Buffer.from(`${header}.${payload}`), key.private_key)
    const assertion = `${header}.${payload}.${base64url(signature)}`

    let response
    const started = Date.now()
    try {
        response = await fetch(TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
        })
    } catch (error) {
        fail(`Could not reach Google: ${error.cause?.message ?? error.message}`, { code: 'api_failed' })
    }
    emit('info', {
        text: `Google: POST ${TOKEN_URL} → ${`${response.status} ${response.statusText}`.trim()}, ${Date.now() - started} ms`,
    })
    const text = await response.text()
    let body
    try {
        body = JSON.parse(text)
    } catch {}
    if (response.ok && body?.access_token) return body.access_token
    const detail = [body?.error, body?.error_description].filter(Boolean).join(': ') || text
    if (response.status === 400 || response.status === 401) {
        fail(`Google did not take the key ${key.private_key_id} of ${key.client_email}: ${detail}`, {
            code: 'key_rejected',
            hint: 'The key may have been deleted in Google Cloud, or its service account disabled: create a new key for it.',
        })
    }
    fail(`Google answered POST ${TOKEN_URL} with ${response.status}: ${detail}`, {
        code: 'api_failed',
        status: response.status,
    })
}

const PLAY_ROOT = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications'
// Where the files of an edit go up, like an .aab: its routes, under /upload.
const PLAY_UPLOAD_ROOT = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications'

// Calls the Google Play Android Developer API with an access token and returns the JSON of the answer, or null when
// it has none. Each call is an info event, with what it asked, what Google answered and how long it took. An error
// fails with what Google says, by what it means: app_missing when Google Play has no app of the package, no_permission
// when the service account was not given it in the Play Console, api_disabled when the API is not enabled in the
// Google Cloud project of the key, key_rejected when the token is not taken, version_code_taken when the .aab has a
// version code that the app has, wrong_key when it is not signed with the upload key of the app, draft_app when a
// release of an app never published is not a draft, not_sent_for_review when the changes of an edit cannot be sent
// for review by the API, and api_failed for the rest. key: the one of the token, as readServiceAccountKey gives it, for
// the hints.
export async function playApi(token, method, route, { key, body } = {}) {
    return playCall(token, method, route, `${PLAY_ROOT}${route}`, {
        key,
        body: body && JSON.stringify(body),
        type: 'application/json',
    })
}

// Uploads a file into an edit, like an .aab to <app>/edits/<id>/bundles, as its bytes, and returns the JSON of the
// answer, as playApi does.
export async function playUpload(token, route, data, { key } = {}) {
    return playCall(token, 'POST', route, `${PLAY_UPLOAD_ROOT}${route}?uploadType=media`, {
        key,
        body: data,
        type: 'application/octet-stream',
    })
}

async function playCall(token, method, route, url, { key, body, type }) {
    let response
    const started = Date.now()
    try {
        response = await fetch(url, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': type },
            body,
        })
    } catch (error) {
        fail(`Could not reach Google Play: ${error.cause?.message ?? error.message}`, {
            code: 'api_failed',
            method,
            route,
        })
    }
    emit('info', {
        text: `Google Play: ${method} ${route} → ${`${response.status} ${response.statusText}`.trim()}, ${Date.now() - started} ms`,
    })
    const text = await response.text()
    let answer = null
    try {
        answer = text ? JSON.parse(text) : null
    } catch {}
    if (response.ok) return answer
    const error = answer?.error ?? {}
    const detail = error.message ?? text
    const reasons = [
        ...(error.details ?? []).map((one) => one.reason),
        ...(error.errors ?? []).map((one) => one.reason),
    ]
    const packageName = decodeURIComponent(route.split('/')[1])
    if (response.status === 401) {
        fail(`Google Play did not take the token of ${key?.client_email ?? 'the key'}: ${detail}`, {
            code: 'key_rejected',
            hint: 'The key may have been deleted in Google Cloud: create a new key for the service account.',
        })
    }
    if (response.status === 403 && (reasons.includes('SERVICE_DISABLED') || /has not been used|is disabled/i.test(detail))) {
        fail(`The Google Play Android Developer API is not enabled in the Google Cloud project ${key?.project_id ?? 'of the key'}.`, {
            code: 'api_disabled',
            hint: `Enable it in https://console.cloud.google.com/apis/library/androidpublisher.googleapis.com${key?.project_id ? `?project=${key.project_id}` : ''}, and try again in a few minutes.`,
        })
    }
    if (response.status === 403 && /does not have permission/i.test(detail)) {
        fail(`The service account ${key?.client_email ?? 'of the key'} has no access to ${packageName} in Google Play: ${detail}`, {
            code: 'no_permission',
            hint: 'Invite its email in the Play Console → Users and permissions, with the app and the permissions of releases.',
        })
    }
    if (response.status === 404 && /package not found/i.test(detail)) {
        fail(`Google Play has no app ${packageName}.`, {
            code: 'app_missing',
            hint: `Create it in the Play Console (https://play.google.com/console), and upload its first .aab there by hand: the API cannot, until then.`,
        })
    }
    if (/version code.*already been used/i.test(detail)) {
        fail(`Google Play has the version code of the .aab already: ${detail}`, {
            code: 'version_code_taken',
            hint: 'Google Play takes each version code of an app once: raise build in uno.config.json, and build again.',
        })
    }
    if (/signed with the wrong key/i.test(detail)) {
        fail(`The .aab is not signed with the upload key of ${packageName}: ${detail}`, {
            code: 'wrong_key',
            hint: 'Build it with the keystore of the upload key, whose certificate the Play Console has in App integrity.',
        })
    }
    if (/draft app/i.test(detail)) {
        fail(`${packageName} has never been published, and Google Play takes only drafts of it: ${detail}`, {
            code: 'draft_app',
            hint: 'Upload its .aab in the Play Console, as a draft, until the app is published.',
        })
    }
    if (/changesNotSentForReview/.test(detail)) {
        fail(`Google Play does not let the API send the changes of ${packageName} for review: ${detail}`, {
            code: 'not_sent_for_review',
        })
    }
    fail(`Google Play answered ${method} ${route} with ${response.status}: ${detail}`, {
        code: 'api_failed',
        status: response.status,
    })
}

// The package name that Google Play knows the app of the project of a root by: the applicationId of its
// platforms/android/app/build.gradle, or undefined when it cannot be read.
export function projectPackageName(root = process.cwd()) {
    let gradle
    try {
        gradle = readFileSync(path.join(root, 'platforms/android/app/build.gradle'), 'utf8')
    } catch {
        return undefined
    }
    return gradle.match(/^\s*applicationId\s*=?\s*["']([^"'$]+)["']/m)?.[1]
}

// The .aab that uno build makes of the project of a root for Google Play, signed: <dist>/build/android/<project>.aab,
// the project being the rootProject.name of platforms/android/settings.gradle, or undefined when it cannot be read.
export function projectAab(root = process.cwd()) {
    let dist
    let name
    try {
        dist = JSON.parse(readFileSync(path.join(root, 'uno.config.json'), 'utf8')).dist
        name = readFileSync(path.join(root, 'platforms/android/settings.gradle'), 'utf8').match(
            /^\s*rootProject\.name\s*=\s*["']([^"']+)["']/m,
        )?.[1]
    } catch {}
    return typeof dist === 'string' && name ? path.join(root, dist, 'build/android', `${name}.aab`) : undefined
}
