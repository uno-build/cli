// Bundles the app for web and native, or only for the platform given, with the options in
// uno.config.json or in the file given with --config. Its paths are relative to the current
// directory. "uno bundle --help" lists the options, generated from ARGS.
import { existsSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineArgs, fail, parseFlags, resolveQuestions, run } from '../lib/args.js'
import { fitGutter, section, success } from '../lib/style.js'
import { hermesBytecodePath, loadUnoConfig, resolveBundleArgs } from './bundle/config.mjs'
import { BUNDLE_BADGES } from './bundle/shared.mjs'

const BUNDLER = join(dirname(fileURLToPath(import.meta.url)), 'bundle', 'bundler.mjs')
const PLATFORMS = ['web', 'native']

function checkConfig(file) {
    const path = resolve(file)
    return existsSync(path) && statSync(path).isFile() ? true : `Config file not found: ${file}`
}

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform should we bundle?',
        options: [
            { value: 'all', hint: '(web and native)' },
            { value: 'web', label: 'Web' },
            { value: 'native', label: 'Native' },
        ],
        default: 'all',
        ask: false,
    },
    config: {
        badge: 'config',
        description: 'Config file with the bundle options',
        default: 'uno.config.json',
        validate: checkConfig,
        // Never asked: the project's own uno.config.json, unless --config names another.
        ask: false,
    },
})

// The flags resolveBundleArgs builds for the bundler, as the options of the JSON of --auto.
function bundleOptions(bundle_args) {
    const options = {}
    for (let index = 0; index < bundle_args.length; index += 2) {
        options[bundle_args[index].slice(2)] = bundle_args[index + 1]
    }
    const output = resolve(options.output)
    const hermes = options.hermes === 'true'
    return {
        platform: options.platform,
        entry: resolve(options.entry),
        output,
        sourcemap: `${output}.map`,
        format: options.format,
        minify: options.minify === 'true',
        components: options.components,
        hermes,
        ...(hermes ? { bytecode: hermesBytecodePath(output) } : {}),
    }
}

async function main() {
    const flags = parseFlags(ARGS, {
        description:
            'Bundles the app with the options in uno.config.json. With --auto, prints the options and the bundles as JSON.',
    })
    // With --auto, stdout carries only the JSON.
    const { auto } = flags
    const args = await resolveQuestions(ARGS, flags)

    const uno_config = loadUnoConfig(process.cwd(), args.config)
    const platforms = args.platform === 'all' ? PLATFORMS : [args.platform]
    // All are validated before the first bundle runs.
    const platform_args = platforms.map((platform) => resolveBundleArgs(uno_config, platform))

    // Each bundle runs in its own process and prints its rows; the section goes above them, in
    // the gutter of their badges.
    if (!auto) {
        fitGutter(BUNDLE_BADGES)
        console.log(`${section('Bundling...')}\n`)
    }
    const start = performance.now()
    for (const [index, bundle_args] of platform_args.entries()) {
        // The bundler's report goes to stdout, left out with --auto; its errors always show.
        const result = spawnSync(process.execPath, [BUNDLER, ...bundle_args], {
            stdio: ['inherit', auto ? 'ignore' : 'inherit', 'inherit'],
        })
        if (result.status !== 0) fail(`The ${platforms[index]} bundle failed.`)
    }
    if (!auto) {
        console.log(success(`Completed in ${Math.round(performance.now() - start)} ms`))
        console.log()
    }

    if (auto) {
        const bundles = platform_args.map(bundleOptions)
        console.log(JSON.stringify({ ...args, config: resolve(args.config), bundles }, null, 4))
    }
}

run(main)
