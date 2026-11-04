// Builds the app for the platform given, with the options in uno.config.json or in the file given
// with --config. Each platform is a script of its own in build/, which build.js runs with --config.
// "uno build --help" lists the options, generated from ARGS.
//
// Usage: uno build [ios] [--platform <platform>] [--config <file>] [--auto]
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

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform should we build?',
        options: [{ value: 'ios', label: 'iOS', hint: '(simulator)' }],
        default: 'ios',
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
function askedAny({ given, auto }) {
    return (
        !auto && Object.entries(ARGS).some(([name, arg]) => !(name in given) && arg.ask !== false)
    )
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
    if (askedAny(flags)) console.log()

    // The builder prints its steps in this gutter, so they line up with the questions.
    const builder = join(BUILDERS, `${args.platform}.mjs`)
    const result = spawnSync(process.execPath, [builder, '--config', args.config], {
        stdio: 'inherit',
        env: gutterEnv(),
    })
    if (result.status !== 0) fail(`The ${args.platform} build failed.`)
}

run(main)
