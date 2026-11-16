// Uploads a signed .ipa to App Store Connect with an App Store Connect key, through altool, which
// takes the bundle id, the version and the build number from the .ipa. The app of that bundle id
// has to exist in App Store Connect, made once on its website: the API cannot make it.
//
// It does not wait for Apple to process the build, which takes from minutes to half an hour: it
// returns the delivery id of the upload, which status.mjs takes to follow it.
//
// It knows nothing of where the files come from, and prints NDJSON (see lib/output.js), whose
// result event has what it did. It runs on macOS only, where altool is, with Xcode.
//
// Usage: node commands/publish/ios/upload.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id>
//                                             --ipa <App.ipa>
//
// Its result:
//   { "ipa": "<path>", "deliveryId": "<id>", "message": "<what happened>" }
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { fail, run } from '../../../lib/output.js'
import { altool, altoolErrors, altoolJson } from './altool.mjs'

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

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') {
        fail('Uploading an iOS app requires macOS with Xcode.', { code: 'unsupported' })
    }
    const ipa_path = path.resolve(options.ipa)

    const { code, stdout, stderr } = await altool(['--upload-package', ipa_path], {
        p8: options.p8,
        issuerId: options['issuer-id'],
        keyId: options['key-id'],
    })
    if (code !== 0) {
        fail(`App Store Connect did not take ${path.basename(ipa_path)}.`, {
            code: 'upload_failed',
            errors: altoolErrors(stdout, stderr).map((text) => ({ text })),
        })
    }

    const result = {
        ipa: ipa_path,
        deliveryId: deliveryId(stdout, stderr) ?? null,
        message:
            'Uploaded successfully. Apple is processing the build, which takes from a few minutes to half an hour.',
    }
    return result
}

run(main)
