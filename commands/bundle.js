// Bundles the app for web and native, or only for the platform given, with the options in
// uno.config.json or in the file given with --config. Its paths are relative to the current
// directory. "uno bundle --help" lists the options, generated from ARGS.
import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineArgs, parseFlags, resolveArgs, run } from '../lib/args.js'
import { forward } from '../lib/output.js'
import { hermesBytecodePath, loadUnoConfig, resolveBundleArgs } from './bundle/config.mjs'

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

// The flags resolveBundleArgs builds for the bundler, as the options in the result.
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
        transforms: options.transforms === 'none' ? [] : options.transforms.split(','),
        version: options.version,
        hermes,
        ...(hermes ? { bytecode: hermesBytecodePath(output) } : {}),
    }
}

async function main() {
    const flags = parseFlags(ARGS, {
        description:
            'Bundles the app with the options in uno.config.json. Its result has the options and the bundles.',
    })
    const args = resolveArgs(ARGS, flags)

    const uno_config = loadUnoConfig(process.cwd(), args.config)
    const platforms = args.platform === 'all' ? PLATFORMS : [args.platform]
    // All are validated before the first bundle runs.
    const platform_args = platforms.map((platform) => resolveBundleArgs(uno_config, platform))

    // Each bundle runs in its own process, with its events, and its result has the files it wrote
    // and what the bundle is made of.
    const bundles = []
    for (const [index, bundle_args] of platform_args.entries()) {
        const bundled = await forward(BUNDLER, bundle_args, {
            failure: `The ${platforms[index]} bundle failed.`,
        })
        bundles.push({ ...bundleOptions(bundle_args), ...bundled })
    }
    return { ...args, config: resolve(args.config), bundles }
}

run(main)
