// Bundles the app for web and native, or only for the platform given, with the options in uno.config.json,
// or in the file given with --config. The paths in it are relative to the current directory.
//
// Usage: uno bundle [web|native] [--config <file>]
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { BUNDLE_BADGES, fail } from './bundle/shared.mjs'
import { fitGutter, section, success } from '../lib/style.js'
import { loadUnoConfig, resolveBundleArgs } from './bundle/config.mjs'

const cwd = process.cwd()
const bundleScript = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'bundle',
    'bundler.mjs',
)
const PLATFORMS = ['web', 'native']
const USAGE = 'Usage: uno bundle [web|native] [--config <file>]'

function main() {
    let parsed
    try {
        parsed = parseArgs({
            args: process.argv.slice(2),
            options: { config: { type: 'string', default: 'uno.config.json' } },
            allowPositionals: true,
        })
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
    const { values, positionals: args } = parsed
    if (args.length > 1 || (args.length === 1 && !PLATFORMS.includes(args[0]))) {
        fail(USAGE)
    }

    const uno_config = loadUnoConfig(cwd, values.config)

    // All are validated before the first bundle runs.
    const platform_args = (args.length === 1 ? args : PLATFORMS).map((target_platform) =>
        resolveBundleArgs(uno_config, target_platform),
    )

    // Each bundle runs in its own process and prints itself; this prints what goes around them.
    fitGutter(BUNDLE_BADGES)
    console.log(`${section('Bundling')}\n`)
    const start = performance.now()
    for (const bundle_args of platform_args) {
        const result = spawnSync(process.execPath, [bundleScript, ...bundle_args], {
            stdio: 'inherit',
        })
        if (result.status !== 0) {
            process.exit(result.status ?? 1)
        }
    }
    console.log(success(`Completed in ${Math.round(performance.now() - start)} ms`))
    console.log()
}

main()
