// Builds the app for the platform given, with the options in uno.config.json or in the file given
// with --config. Each platform is a folder of its own in build/, whose build.mjs build.js runs
// with the other arguments as flags. "uno build --help" lists the options, generated from ARGS.
//
// Usage: uno build [--platform ios|android|macos|web] [--target device|simulator] [--configuration release|debug]
//                  [--distribution app-development|ad-hoc|app-store|enterprise|local|developer-id]
//                  [--signing managed|team|keychain|p12|unsigned (iOS) | project|keystore|unsigned (Android)]
//                  [--team <id|name> | --identity <name|sha1> | --identity-p12 <file>]
//                  [--profile <file>]
//                  [--unsigned (iOS)] [--release [--format apk|aab] [--keystore <file> | --unsigned]]
//                  [--developer-id <identity> [--notary-profile <profile>]] [--build-number <n>] [--config <file>]
//
// An iOS build is for devices, unless --target simulator, which is for CI, like tests on a simulator:
// uno run makes its own. A device build of iOS is for the distribution of --distribution, and goes with its .ipa. It is signed
// as --signing says: by Xcode with the team, as uno run does, a paid one for a distribution that is not
// development, which Xcode archives and exports for it; without an Apple account
// in Xcode, like on CI, with --identity or --identity-p12 and a profile; or by uno, with an identity and
// a profile it keeps in ~/.uno/credentials; or unsigned, with --unsigned too, to sign it later, for no
// distribution yet, without .ipa. Without --signing, the flags say which. An Android build is a
// debug APK, or with --release a release APK or AAB, signed as --signing says: with the keystore of the
// project (uno credentials), the default, with the one of --keystore, whose password is
// UNO_KEYSTORE_PASSWORD or its .password file, or unsigned, with --unsigned too, to sign it later. Only
// the command line builds unsigned, on both: the TUI does not. A build makes no
// credentials: a missing one fails before compiling. The build number of a native build,
// which the stores take once for each upload, is build of uno.config.json, or --build-number.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fail, parseFlags, resolveArgs, run } from '../lib/args.js'
import { forward } from '../lib/output.js'
import { ARGS } from './build/args.mjs'
import { asFlags, teamId } from './build/ios/args.mjs'

const BUILDERS = join(dirname(fileURLToPath(import.meta.url)), 'build')

// The questions live in build/args.mjs, which the TUI asks too.
export { ARGS }

async function main() {
    const flags = parseFlags(ARGS, {
        description: 'Builds the app for the platform given, with the options in uno.config.json.',
    })
    const args = resolveArgs(ARGS, flags)

    // The builder takes the arguments as flags, but the platform, which picks it, and the way of
    // signing, which the flags of the signing say to it.
    const { platform, signing, ...rest } = args
    if (platform === 'ios' && rest.team) rest.team = teamId(rest.team)
    if (platform === 'macos' && signing) rest.signing = signing
    else if (signing === 'managed') rest.managed = true
    // An unsigned build of iOS is for no distribution yet: it is signed for one later. The
    // distribution is asked before the signing, so its default is dropped here, and one given fails.
    if (platform === 'ios' && signing === 'unsigned') {
        if (flags.given.distribution) {
            fail('--distribution does not apply with --signing unsigned: it is signed for one later.', {
                code: 'arg_not_applicable',
                exitCode: 2,
                arg: 'distribution',
            })
        }
        delete rest.distribution
    }
    const builder = join(BUILDERS, platform, 'build.mjs')
    return forward(builder, asFlags(rest), { failure: `The ${args.platform} build failed.` })
}

run(main)
