// Builds the app of a project for publishing: for a device, unsigned, with build/ios/build.mjs and
// --unsigned, into <dist>/build/ios of the project, as <App>-unsigned.app. sign.mjs signs it after, once
// for each upload, with the build number of that upload.
//
// It prints NDJSON (see lib/output.js), as the other scripts of publish/ios do: the steps of the
// build of build/ios/build.mjs, and a result event with what it made. It runs on macOS only, with
// Xcode.
//
// It takes the uno.config.json of the project, as the other scripts take every path: the project
// is the folder it is in, where platforms/ios is, and its paths are relative to it.
//
// Usage: node commands/publish/ios/build.mjs --config <uno.config.json>
//
// Its result:
//   { "app": "<path>", "bundleId": "<bundle id>", "version": "<x.y.z>", "buildNumber": "<n>" }
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fail, forward, run } from '../../../lib/output.js'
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
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    if (!options.config) {
        fail('Missing --config.', { code: 'missing_arg', exitCode: 2, arg: 'config', hint: USAGE })
    }
    if (!existsSync(options.config) || !statSync(options.config).isFile()) {
        fail(`--config not found: ${options.config}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'config',
            value: options.config,
        })
    }
    return options
}

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') {
        fail('Building for iOS requires macOS with Xcode.', { code: 'unsupported' })
    }
    // The builder runs in the folder of the project, as uno build does.
    const config_path = path.resolve(options.config)
    const cwd = path.dirname(config_path)
    // A wrong config fails here, before the build.
    loadUnoConfig(cwd, config_path)

    // The steps and the errors of the builder are its own; its result has the app.
    const { app: app_path } = await forward(
        BUILDER,
        ['--target', 'device', '--unsigned', '--config', config_path],
        { cwd, failure: 'The iOS build failed.' },
    )
    return {
        app: app_path,
        bundleId: await infoPlist(app_path, 'CFBundleIdentifier'),
        version: await infoPlist(app_path, 'CFBundleShortVersionString'),
        buildNumber: await infoPlist(app_path, 'CFBundleVersion'),
    }
}

run(main)
