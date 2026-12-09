// What upload.mjs and status.mjs share: running altool, the tool of Xcode that talks to
// App Store Connect, with an App Store Connect key, and reading what it prints. It is a module,
// not a script.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { CommandError, emitExec } from '../../../lib/output.js'

// Runs altool with the key given, and resolves with its stdout and stderr, whatever it exits
// with. Its output is JSON unless json is false: the --build-status of altool crashes writing its
// answer as JSON.
export function altool(args, { p8, issuerId, keyId, json = true, announce = false }) {
    const key_args = [
        '--api-key',
        keyId,
        '--api-issuer',
        issuerId,
        '--p8-file-path',
        path.resolve(p8),
        ...(json ? ['--output-format', 'json'] : []),
    ]
    const all_args = ['altool', ...args, ...key_args]
    if (announce) emitExec('xcrun', all_args)
    return new Promise((resolve, reject) => {
        const child = spawn('xcrun', all_args, {
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) =>
            reject(new CommandError(`Failed to run altool: ${error.message}`)),
        )
        child.on('close', (code) => resolve({ code, stdout, stderr }))
    })
}

// The JSON altool prints with --output-format json, on stdout or on stderr, between other lines.
export function altoolJson(stdout, stderr) {
    for (const text of [stdout, stderr]) {
        const start = text.indexOf('{')
        const end = text.lastIndexOf('}')
        if (start === -1 || end < start) continue
        try {
            return JSON.parse(text.slice(start, end + 1))
        } catch {}
    }
    return undefined
}

// What altool says went wrong: the messages of the errors of its JSON, or the details of the
// answers of Apple, or its ERROR lines without their dates and codes, or else all it printed, but
// the line that says where it runs from.
export function altoolErrors(stdout, stderr) {
    const unique = (messages) => [...new Set(messages.map((text) => text?.trim()).filter(Boolean))]
    const errors = unique(
        (altoolJson(stdout, stderr)?.['product-errors'] ?? []).map((error) => error.message),
    )
    if (errors.length > 0) return errors
    const output = `${stdout}\n${stderr}`
    const details = unique([...output.matchAll(/\bdetail = "(.+?)";/g)].map(([, detail]) => detail))
    if (details.length > 0) return details
    const lines = unique(
        output
            .split('\n')
            .filter((line) => line.includes('ERROR:') && !line.includes('ExitFailure'))
            .map((line) =>
                line.replace(/^.*?ERROR:\s*(\[[^\]]*\]\s*)?/, '').replace(/\s*\(-?\d+\)\s*$/, ''),
            ),
    )
    if (lines.length > 0) return lines
    return unique(output.split('\n').filter((line) => !line.startsWith('Running altool')))
}
