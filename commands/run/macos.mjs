import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { run } from '../../lib/output.js'
import { buildApp, requireMac } from '../build/macos/app.mjs'
import { exec } from '../build/native.mjs'
import { loadUnoConfig } from '../bundle/config.mjs'
import { runNativeConsole } from '../bundle/console.mjs'

async function main() {
    requireMac()
    const { values: options } = parseArgs({
        options: {
            config: { type: 'string', default: 'uno.config.json' },
            app: { type: 'string' },
            timeout: { type: 'string' },
            'exit-on-error': { type: 'boolean' },
        },
    })
    const root = process.cwd()
    let app = options.app
    if (!app) {
        const config = loadUnoConfig(root, options.config)
        const dir = path.join(root, config.dist, 'run/macos')
        const built = await buildApp(root, config, { config: options.config, configuration: 'debug' }, dir, true)
        app = built.app
    }
    const name = await exec('plutil', ['-extract', 'CFBundleExecutable', 'raw', path.join(app, 'Contents/Info.plist')])
    const executable = path.join(app, 'Contents/MacOS', name)
    const result = await runNativeConsole(root, executable, [], { ...process.env, UNO_CDP: 'true' }, {
        timeout: options.timeout ? Number(options.timeout) : undefined,
        exitOnError: options['exit-on-error'],
    })
    return { platform: 'macos', app, ...result }
}

run(main)
