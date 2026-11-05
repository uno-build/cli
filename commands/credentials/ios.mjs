// The credentials of iOS, kept in ~/.uno/credentials/apple. "uno credentials ios" runs it
// through commands/credentials.js, which passes its gutter in UNO_GUTTER.
//
//   --action identity   Creates a signing identity of --type development or distribution, with
//                       the App Store Connect key, and adds it to the keychain and to a .p12.
//
// Usage: node commands/credentials/ios.mjs --action identity [--type development|distribution]
//                                          [--asc-key-id <id> --asc-issuer-id <id> --asc-key <file.p8>]
import { homedir } from 'node:os'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { fail, run } from '../../lib/args.js'
import { spinner } from '../../lib/spinner.js'
import { badge, colorize, colors, row, success } from '../../lib/style.js'
import { createIdentity, IDENTITY_TYPES, savedCredentials } from './apple.mjs'

const USAGE =
    'Usage: node commands/credentials/ios.mjs --action identity [--type development|distribution] [--asc-key-id <id> --asc-issuer-id <id> --asc-key <file.p8>]'
const ACTIONS = { identity: identityAction }

// A path under the home directory as ~/…, shorter to read.
function homePath(file) {
    const home = homedir()
    return file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file
}

// The key of App Store Connect: the flags, or else the saved one.
function credentials(options) {
    const saved = savedCredentials() ?? {}
    const key = {
        keyId: options['asc-key-id'] ?? saved.keyId,
        issuerId: options['asc-issuer-id'] ?? saved.issuerId,
        keyPath: options['asc-key'] ?? saved.keyPath,
    }
    if (Object.values(key).some((value) => !value)) {
        fail('This needs the App Store Connect key: --asc-key-id, --asc-issuer-id and --asc-key.')
    }
    return key
}

async function identityAction(options) {
    const type = options.type ?? 'development'
    if (!(type in IDENTITY_TYPES)) {
        fail(`Invalid type: ${type} (options: ${Object.keys(IDENTITY_TYPES).join(', ')})`)
    }
    const { hash, name, p12 } = await createIdentity(type, credentials(options), { spinner })
    console.log(`\n${badge('identity', 'done', name)}`)
    console.log(row(colorize(`${hash}   (in the keychain)`, colors.dim)))
    console.log(row(colorize(`${homePath(p12)}   (for other machines)`, colors.dim)))
}

async function main() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                action: { type: 'string' },
                type: { type: 'string' },
                'asc-key-id': { type: 'string' },
                'asc-issuer-id': { type: 'string' },
                'asc-key': { type: 'string' },
            },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
    const action = ACTIONS[options.action]
    if (!action)
        fail(
            `Invalid action: ${options.action} (options: ${Object.keys(ACTIONS).join(', ')})\n${USAGE}`,
        )
    if (process.platform !== 'darwin') fail('The credentials of iOS need macOS.')

    const start = performance.now()
    await action(options)
    console.log(`\n${success(`Completed in ${Math.round(performance.now() - start)} ms`)}\n`)
}

run(main)
