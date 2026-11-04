// Builds the app for the platform given, with the options in uno.config.json or in the file given
// with --config. Each platform is a script of its own in build/, which build.js runs with the
// other arguments as flags. "uno build --help" lists the options, generated from ARGS.
//
// Usage: uno build [ios] [--target simulator|device] [--identity <name> --profile <file>]
//                  [--config <file>] [--auto]
import { existsSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineArgs, fail, parseFlags, resolveQuestions, run } from '../lib/args.js'
import { gutterEnv, section } from '../lib/style.js'

const BUILDERS = join(dirname(fileURLToPath(import.meta.url)), 'build')

function checkConfig(file) {
    const path = resolve(file)
    return existsSync(path) && statSync(path).isFile() ? true : `Config file not found: ${file}`
}

function checkProfile(file) {
    const path = resolve(file)
    if (!existsSync(path) || !statSync(path).isFile())
        return `Provisioning profile not found: ${file}`
    return file.endsWith('.mobileprovision') ? true : `Not a .mobileprovision file: ${file}`
}

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform should we build?',
        options: [{ value: 'ios', label: 'iOS' }],
        default: 'ios',
    },
    target: {
        badge: 'target',
        description: 'Where should it run?',
        options: [
            { value: 'simulator', label: 'Simulator' },
            { value: 'device', label: 'Device' },
        ],
        default: 'simulator',
        when: (args) => args.platform === 'ios',
    },
    // A device only runs an app signed with a development identity and a provisioning profile
    // that includes it. Never asked: they are passed as flags.
    identity: {
        description:
            'With --target device: the signing identity, e.g. "Apple Development: Name (ID)"',
        required: true,
        ask: false,
        when: (args) => args.target === 'device',
    },
    profile: {
        description: 'With --target device: the provisioning profile (.mobileprovision)',
        required: true,
        validate: checkProfile,
        ask: false,
        when: (args) => args.target === 'device',
    },
    config: {
        badge: 'config',
        description: 'Config file with the build options',
        default: 'uno.config.json',
        validate: checkConfig,
        // Never asked: the project's own uno.config.json, unless --config names another.
        ask: false,
    },
})

// "uno build ios" reaches this script as "build.js ios", so a first argument that is not a flag
// is taken as --platform.
function platformAsFlag(argv) {
    const [first, ...rest] = argv
    return first !== undefined && !first.startsWith('-') ? ['--platform', first, ...rest] : argv
}

// Whether resolveQuestions asked something, and so printed questions.
function askedAny({ given, auto }, args) {
    return !auto && Object.keys(args).some((name) => !(name in given) && ARGS[name].ask !== false)
}

// The arguments the builder takes, as flags: all but the platform, which picks the builder.
function builderFlags(args) {
    return Object.entries(args)
        .filter(([name]) => name !== 'platform')
        .flatMap(([name, value]) => [`--${name}`, value])
}

async function main() {
    const flags = parseFlags(ARGS, {
        description: 'Builds the app for the platform given, with the options in uno.config.json.',
        argv: platformAsFlag(process.argv.slice(2)),
    })
    // Above the questions, in the gutter defineArgs fitted to their badges.
    console.log(`${section('Building...')}\n`)
    const args = await resolveQuestions(ARGS, flags, { printCommand: false })
    // The steps of the build go apart from the questions.
    if (askedAny(flags, args)) console.log()

    // The builder prints its steps in this gutter, so they line up with the questions.
    const builder = join(BUILDERS, `${args.platform}.mjs`)
    const result = spawnSync(process.execPath, [builder, ...builderFlags(args)], {
        stdio: 'inherit',
        env: gutterEnv(),
    })
    if (result.status !== 0) fail(`The ${args.platform} build failed.`)
}

run(main)
