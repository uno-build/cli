// Uploads a signed .ipa to App Store Connect with an App Store Connect key, through altool, which
// takes the bundle id, the version and the build number from the .ipa. The app of that bundle id
// has to exist in App Store Connect, made once on its website: the API cannot make it.
//
// It does not wait for Apple to process the build, which takes from minutes to half an hour: it
// returns the delivery id of the upload, which ios-status.mjs takes to follow it.
//
// It knows nothing of where the files come from, and prints what it did as JSON on stdout; its
// errors go to stderr. It runs on macOS only, where altool is, with Xcode.
//
// Usage: node commands/publish/ios-upload.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id>
//                                            --ipa <App.ipa>
//
// Prints:
//   { "ipa": "<path>", "deliveryId": "<id>", "message": "<what altool said>" }
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { fail, run } from '../../lib/args.js'

const USAGE =
    'Usage: node commands/publish/ios-upload.mjs --p8 <AuthKey_XXXX.p8> --issuer-id <id> --key-id <id> --ipa <App.ipa>'
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

// Runs altool and resolves with its stdout and stderr, whatever it exits with.
function altool(args) {
    return new Promise((resolve) => {
        const child = spawn('xcrun', ['altool', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) => fail(`Failed to run altool: ${error.message}`))
        child.on('close', (code) => resolve({ code, stdout, stderr }))
    })
}

// What altool says went wrong: the details of the answers of Apple, or else its ERROR lines,
// without their dates and codes.
function altoolErrors(output) {
    const details = [...output.matchAll(/\bdetail = "(.+?)";/g)].map(([, detail]) => detail)
    if (details.length > 0) return [...new Set(details)]
    return [
        ...new Set(
            output
                .split('\n')
                .filter((line) => line.includes('ERROR:') && !line.includes('ExitFailure'))
                .map((line) =>
                    line
                        .replace(/^.*?ERROR:\s*(\[[^\]]*\]\s*)?/, '')
                        .replace(/\s*\(-?\d+\)\s*$/, ''),
                ),
        ),
    ]
}

// The delivery id of the upload, from the JSON of altool, or else from its text.
function deliveryId(output) {
    try {
        const json = JSON.parse(output.slice(output.indexOf('{')))
        const found = JSON.stringify(json).match(
            new RegExp(`"[^"]*delivery[^"]*"\\s*:\\s*"(${UUID.source})"`, 'i'),
        )
        if (found) return found[1]
    } catch {}
    return output.match(new RegExp(`delivery[^\\n]*?(${UUID.source})`, 'i'))?.[1]
}

// The message of altool when it succeeds.
function successMessage(output) {
    try {
        const json = JSON.parse(output.slice(output.indexOf('{')))
        if (json['success-message']) return json['success-message']
    } catch {}
    return output
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('Running altool'))
        .join('\n')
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
        fail(`${error.message}\n${USAGE}`)
    }
    const missing = ['p8', 'issuer-id', 'key-id', 'ipa'].filter((name) => !options[name])
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.\n${USAGE}`)
    }
    for (const name of ['p8', 'ipa']) {
        if (!existsSync(options[name])) fail(`--${name} not found: ${options[name]}`)
    }
    if (!options.ipa.endsWith('.ipa')) fail(`--ipa is not an .ipa: ${options.ipa}`)
    return options
}

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') fail('Uploading an iOS app requires macOS with Xcode.')
    const ipa_path = path.resolve(options.ipa)

    const { code, stdout, stderr } = await altool([
        '--upload-package',
        ipa_path,
        '--api-key',
        options['key-id'],
        '--api-issuer',
        options['issuer-id'],
        '--p8-file-path',
        path.resolve(options.p8),
        '--output-format',
        'json',
    ])
    const output = `${stdout}\n${stderr}`
    if (code !== 0) {
        const errors = altoolErrors(output)
        fail(
            `App Store Connect did not take ${path.basename(ipa_path)}.\n${errors.length > 0 ? errors.join('\n') : output.trim()}`,
        )
    }

    const result = {
        ipa: ipa_path,
        deliveryId: deliveryId(output) ?? null,
        message: successMessage(stdout),
    }
    console.log(JSON.stringify(result, null, 4))
}

run(main)
