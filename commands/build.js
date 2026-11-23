// Builds the app for the platform given, with the options in uno.config.json or in the file given
// with --config. Each platform is a folder of its own in build/, whose build.mjs build.js runs
// with the other arguments as flags. "uno build --help" lists the options, generated from ARGS.
//
// Usage: uno build [ios|android|web] [--target simulator|device] [--configuration release|debug]
//                  [--distribution development|ad-hoc|app-store|enterprise]
//                  [--signing managed|team|keychain|p12]
//                  [--team <id|name> | --identity <name|sha1> | --identity-p12 <file>]
//                  [--profile <file>] [--asc-key <p8> --asc-key-id <id> --asc-issuer-id <id>]
//                  [--release [--format apk|aab] [--keystore <file> [--keystore-alias <alias>] | --unsigned]]
//                  [--config <file>]
//
// A device build of iOS is for the distribution of --distribution, and goes with its .ipa. It is signed
// as --signing says: by Xcode with the team, as uno run does, for development; without an Apple account
// in Xcode, like on CI, with --identity or --identity-p12 and a profile; or by uno, with an identity and
// a profile it keeps, or makes with the key of App Store Connect given once. Without --signing, the flags
// say which. An Android build is a debug APK, or with --release a release APK or AAB, signed with the key of
// --keystore, whose password is UNO_KEYSTORE_PASSWORD or its .password file, or with the upload key uno keeps
// for the app, which it generates the first time.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { firstAsFlag, parseFlags, resolveArgs, run } from '../lib/args.js'
import { forward } from '../lib/output.js'
import { ARGS } from './build/args.mjs'
import { asFlags, teamId } from './build/ios/args.mjs'

const BUILDERS = join(dirname(fileURLToPath(import.meta.url)), 'build')

// The questions live in build/args.mjs, which the TUI asks too.
export { ARGS }

async function main() {
    const flags = parseFlags(ARGS, {
        description: 'Builds the app for the platform given, with the options in uno.config.json.',
        argv: firstAsFlag(process.argv.slice(2), 'platform'),
    })
    const args = resolveArgs(ARGS, flags)

    // The builder takes the arguments as flags, but the platform, which picks it, and the way of
    // signing, which the flags of the signing say to it.
    const { platform, signing, ...rest } = args
    if (rest.team) rest.team = teamId(rest.team)
    if (signing === 'managed') rest.managed = true
    const builder = join(BUILDERS, platform, 'build.mjs')
    return forward(builder, asFlags(rest), { failure: `The ${args.platform} build failed.` })
}

run(main)
