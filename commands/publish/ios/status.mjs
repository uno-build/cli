// Says where an upload of upload.mjs is, by its delivery id: from the upload to App Store
// Connect, which may still reject it, to the build processed and ready in TestFlight. It asks
// once, through altool with an App Store Connect key; the command that runs it decides whether to
// ask again until Apple is done.
//
// It prints NDJSON (see lib/output.js), whose result event has what Apple says: the state of the
// build, the errors of processing when it failed, and the other values of the answer. altool
// answers in text: its --output-format json crashes for --build-status.
// It runs on macOS only, where altool is, with Xcode.
//
// Usage: node commands/publish/ios/status.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id>
//                                             --delivery-id <id>
//
// Its result:
//   {
//     "deliveryId": "<id>", "state": "<BUILD-STATUS of Apple, or null>",
//     "errors": [{ "code", "message" }],
//     "details": { "buildStatus", "importStatus", "isOnAppStoreConnect", … }
//   }
import { existsSync, realpathSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fail, run } from '../../../lib/output.js'
import { altool, altoolErrors } from './altool.mjs'

const USAGE =
    'Usage: node commands/publish/ios/status.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id> --delivery-id <id>'

// The answer of altool, in text: lines of "= NAME: value", and the errors of processing under
// "= PROCESSING-ERRORS:", each with its code in parentheses at the end. Returns the values by
// their name, in camel case (BUILD-STATUS → buildStatus), and the errors as { code, message }.
export function parseBuildStatus(output) {
    const values = {}
    const errors = []
    let in_errors = false
    for (const raw of output.split('\n')) {
        const line = raw.trim()
        const value = line.match(/^=\s*([A-Z][A-Z-]+):\s*(.*)$/)
        if (value) {
            const [, name, text] = value
            in_errors = name === 'PROCESSING-ERRORS'
            if (!in_errors && text) {
                const key = name
                    .toLowerCase()
                    .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
                values[key] = text
            }
            continue
        }
        if (in_errors && line.startsWith('=')) {
            const error = line.replace(/^=\s*/, '').match(/^(.*?)\s*\((\d+)\)$/)
            if (error) errors.push({ code: error[2], message: error[1] })
            else if (line.replace(/^=\s*/, ''))
                errors.push({ code: null, message: line.replace(/^=\s*/, '') })
            continue
        }
        // The errors end where altool writes something else.
        if (line && !line.startsWith('=')) in_errors = false
    }
    return { values, errors }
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
                'delivery-id': { type: 'string' },
            },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    const missing = ['p8', 'issuer-id', 'key-id', 'delivery-id'].filter((name) => !options[name])
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.`, {
            code: 'missing_arg',
            exitCode: 2,
            arg: missing[0],
            hint: USAGE,
        })
    }
    if (!existsSync(options.p8)) {
        fail(`--p8 not found: ${options.p8}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'p8',
            value: options.p8,
        })
    }
    return options
}

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') {
        fail('Asking for the status of an upload requires macOS with Xcode.', {
            code: 'unsupported',
        })
    }

    const { code, stdout, stderr } = await altool(
        ['--build-status', '--delivery-id', options['delivery-id']],
        { p8: options.p8, issuerId: options['issuer-id'], keyId: options['key-id'], json: false },
    )
    if (code !== 0) {
        fail(`App Store Connect did not say where the upload ${options['delivery-id']} is.`, {
            code: 'api_failed',
            errors: altoolErrors(stdout, stderr).map((text) => ({ text })),
        })
    }

    const { values, errors } = parseBuildStatus(`${stdout}\n${stderr}`)
    const result = {
        deliveryId: options['delivery-id'],
        // PROCESSING while Apple works on it, then VALID, or FAILED with its errors.
        state: values.buildStatus ?? null,
        errors,
        details: values,
    }
    return result
}

// Only when it is run: the tests import parseBuildStatus.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(main)
