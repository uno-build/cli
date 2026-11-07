// Builds the app of a project for publishing: for a device, unsigned, with build/ios/build.mjs and
// --unsigned, into <dist>/build/ios/device of the project. sign.mjs signs it after, once
// for each upload, with the build number of that upload.
//
// It prints what it made as JSON on stdout, as the other scripts of publish/ios do; the steps of
// the build, which build/ios/build.mjs prints, and the errors go to stderr. It runs on macOS only, with
// Xcode.
//
// It takes the uno.config.json of the project, as the other scripts take every path: the project
// is the folder it is in, where platforms/ios is, and its paths are relative to it.
//
// Usage: node commands/publish/ios/build.mjs --config <uno.config.json>
//
// Prints:
//   { "app": "<path>", "bundleId": "<bundle id>", "version": "<x.y.z>", "buildNumber": "<n>" }
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fail, run } from '../../../lib/args.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { exec } from '../../build/ios/xcode.mjs'

const USAGE = 'Usage: node commands/publish/ios/build.mjs --config <uno.config.json>'
const BUILDER = fileURLToPath(new URL('../../build/ios/build.mjs', import.meta.url))

function infoPlist(app_path, key) {
    return exec('plutil', ['-extract', key, 'raw', path.join(app_path, 'Info.plist')])
}

function parseOptions() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: { config: { type: 'string' } },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
    if (!options.config) fail(`Missing --config.\n${USAGE}`)
    if (!existsSync(options.config) || !statSync(options.config).isFile()) {
        fail(`--config not found: ${options.config}`)
    }
    return options
}

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') fail('Building for iOS requires macOS with Xcode.')
    // The builder runs in the folder of the project, as uno build does.
    const config_path = path.resolve(options.config)
    const cwd = path.dirname(config_path)
    const uno_config = loadUnoConfig(cwd, config_path)

    // The builder prints its steps on stdout too: they go to stderr, which leaves stdout to the
    // JSON. Its errors are already on stderr.
    const result = spawnSync(
        process.execPath,
        [BUILDER, '--target', 'device', '--unsigned', '--config', config_path],
        { cwd, stdio: ['ignore', process.stderr, process.stderr] },
    )
    if (result.error) fail(`Failed to run build/ios/build.mjs: ${result.error.message}`)
    if (result.status !== 0) fail('The iOS build failed.')

    // The builder leaves only the app it built in its build folder.
    const build_dir = path.join(cwd, uno_config.dist, 'build/ios/device')
    const app = existsSync(build_dir)
        ? readdirSync(build_dir).find((file) => file.endsWith('.app'))
        : undefined
    if (!app) fail(`The iOS build left no app in ${path.relative(cwd, build_dir)}.`)
    const app_path = path.join(build_dir, app)

    console.log(
        JSON.stringify(
            {
                app: app_path,
                bundleId: await infoPlist(app_path, 'CFBundleIdentifier'),
                version: await infoPlist(app_path, 'CFBundleShortVersionString'),
                buildNumber: await infoPlist(app_path, 'CFBundleVersion'),
            },
            null,
            4,
        ),
    )
}

run(main)
