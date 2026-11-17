// Builds the app for the platform given, with the options in uno.config.json or in the file given
// with --config. Each platform is a folder of its own in build/, whose build.mjs build.js runs
// with the other arguments as flags. "uno build --help" lists the options, generated from ARGS.
//
// Usage: uno build [ios|android|web] [--target simulator|device]
//                  [--team <id|name> | --identity <name|sha1> | --identity-p12 <file>]
//                  [--profile <file>] [--release] [--config <file>]
//
// A device build is signed by Xcode with the team asked, as uno run does. On CI, without an Apple
// account in Xcode, --identity or --identity-p12 and --profile sign it instead. An Android build is a
// debug APK, or with --release an unsigned release one.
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

    // The builder takes the arguments as flags, but the platform, which picks it.
    const { platform, ...rest } = args
    if (rest.team) rest.team = teamId(rest.team)
    const builder = join(BUILDERS, platform, 'build.mjs')
    return forward(builder, asFlags(rest), { failure: `The ${args.platform} build failed.` })
}

run(main)
