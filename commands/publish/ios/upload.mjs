// Uploads a signed .ipa to App Store Connect with an App Store Connect key, through altool, which
// takes the bundle id, the version and the build number from the .ipa. The app of that bundle id
// has to exist in App Store Connect, made once on its website: the API cannot make it.
//
// Before uploading, it checks what Apple would refuse after a long upload: an .ipa that is not signed for the App
// Store (invalid_ipa), an app that App Store Connect does not have (app_missing), and a build number that the app
// has already for that version (build_number_taken).
//
// It does not wait for Apple to process the build, which takes from minutes to half an hour: it
// returns the delivery id of the upload, which status.mjs takes to follow it. uno submit runs it,
// with the key uno keeps for the team of the .ipa, and follows it with status.mjs when asked.
//
// It knows nothing of where the files come from, and prints NDJSON (see lib/output.js), whose
// result event has what it did. It runs on macOS only, where altool is, with Xcode.
//
// Usage: node commands/publish/ios/upload.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id>
//                                             --ipa <App.ipa>
//
// Its result:
//   { "ipa": "<path>", "bundleId", "version", "buildNumber", "deliveryId": "<id>", "message": "<what happened>" }
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { api, createToken } from '../../../lib/apple.js'
import { fail, run, step } from '../../../lib/output.js'
import { altool, altoolErrors, altoolJson } from './altool.mjs'
import { ipaInfo } from './ipa.mjs'

const USAGE =
    'Usage: node commands/publish/ios/upload.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id> --ipa <App.ipa>'
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

// The delivery id of the upload, from the JSON of altool, or else from its text.
function deliveryId(stdout, stderr) {
    const json = altoolJson(stdout, stderr)
    const found = json
        ? JSON.stringify(json).match(
            new RegExp(`"[^"]*delivery[^"]*"\\s*:\\s*"(${UUID.source})"`, 'i'),
        )
        : undefined
    if (found) return found[1]
    return `${stdout}\n${stderr}`.match(new RegExp(`delivery[^\\n]*?(${UUID.source})`, 'i'))?.[1]
}

function parseOptions() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                p8: { type: 'string' },
                'issuer-id': { type: 'string' },
                'key-id': { type: 'string' },
                ipa: { type: 'string' },
            },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    const missing = ['p8', 'issuer-id', 'key-id', 'ipa'].filter((name) => !options[name])
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.`, {
            code: 'missing_arg',
            exitCode: 2,
            arg: missing[0],
            hint: USAGE,
        })
    }
    for (const name of ['p8', 'ipa']) {
        if (!existsSync(options[name])) {
            fail(`--${name} not found: ${options[name]}`, {
                code: 'invalid_arg',
                exitCode: 2,
                arg: name,
                value: options[name],
            })
        }
    }
    if (!options.ipa.endsWith('.ipa')) {
        fail(`--ipa is not an .ipa: ${options.ipa}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'ipa',
            value: options.ipa,
        })
    }
    return options
}

// What App Store Connect would refuse, before the upload: an .ipa not for the App Store, an app it does not have, or
// a build number of the app for that version that it has already.
export async function checkUpload(options, name, ipa) {
    if (ipa.distribution !== 'app-store') {
        fail(`${name} is not signed for the App Store${ipa.distribution ? `: it is ${ipa.distribution}` : ''}.`, {
            code: 'invalid_ipa',
            hint: 'Build it with --distribution app-store.',
        })
    }
    const token = createToken({
        keyId: options['key-id'],
        issuerId: options['issuer-id'],
        keyPath: path.resolve(options.p8),
    })
    const [app] = await api(
        token,
        'GET',
        `/apps?filter[bundleId]=${encodeURIComponent(ipa.bundleId)}&fields[apps]=bundleId,name&limit=1`,
    )
    if (!app) {
        fail(`App Store Connect has no app "${ipa.bundleId}"`, {
            code: 'app_missing',
            hint: `Create it once in https://appstoreconnect.apple.com/apps, with + → New App and the bundle id ${ipa.bundleId}: the API cannot.`,
        })
    }
    const [taken] = await api(
        token,
        'GET',
        `/builds?filter[app]=${app.id}&filter[version]=${encodeURIComponent(ipa.buildNumber)}` +
        `&filter[preReleaseVersion.version]=${encodeURIComponent(ipa.version)}&limit=1`,
    )
    if (taken) {
        fail(`${app.attributes.name} has the build ${ipa.buildNumber} of ${ipa.version} already.`, {
            code: 'build_number_taken',
            hint: 'Raise build in uno.config.json, or pass --build-number to uno build, and build it again.',
        })
    }
}

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') {
        fail('Uploading an iOS app requires macOS with Xcode.', { code: 'unsupported' })
    }
    const ipa_path = path.resolve(options.ipa)
    const name = path.basename(ipa_path)
    const ipa = await ipaInfo(ipa_path)
    await step('Checking it with App Store Connect', () => checkUpload(options, name, ipa))

    const { code, stdout, stderr } = await step(`Uploading ${name}`, () => altool(['--upload-package', ipa_path], {
        p8: options.p8,
        issuerId: options['issuer-id'],
        keyId: options['key-id'],
        announce: true,
    }))
    if (code !== 0) {
        fail(`App Store Connect did not take ${name}.`, {
            code: 'upload_failed',
            errors: altoolErrors(stdout, stderr).map((text) => ({ text })),
        })
    }

    const result = {
        ipa: ipa_path,
        bundleId: ipa.bundleId,
        version: ipa.version,
        buildNumber: ipa.buildNumber,
        deliveryId: deliveryId(stdout, stderr) ?? null,
        message:
            'Uploaded successfully. Apple is processing the build, which takes from a few minutes to half an hour.',
    }
    return result
}

// Only when it is run: the tests import checkUpload.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(main)
