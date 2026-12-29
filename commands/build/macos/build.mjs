import process from 'node:process'
import { parseArgs } from 'node:util'
import { recordBuild } from '../../../lib/builds.js'
import { fail, run, step } from '../../../lib/output.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { exec } from '../native.mjs'
import { buildApp, requireMac } from './app.mjs'
import { storeTeams } from './sign.mjs'

async function pack(app, profile) {
    const zip = app.slice(0, -4) + '.zip'
    const archive = () => exec('ditto', ['-c', '-k', '--keepParent', app, zip])
    await step('Packing the macOS app', archive)
    if (profile) {
        await step('Notarizing the macOS app', async () => {
            const result = JSON.parse(await exec('xcrun', [
                'notarytool', 'submit', zip, '--keychain-profile', profile, '--wait', '--output-format', 'json',
            ]))
            if (result.status !== 'Accepted')
                fail(`Apple returned ${result.status} for submission ${result.id}.`, { code: 'notarization_failed' })
            await exec('xcrun', ['stapler', 'staple', app])
            await archive()
        })
    }
    return zip
}

async function main() {
    requireMac()
    const { values: options } = parseArgs({
        options: {
            config: { type: 'string', default: 'uno.config.json' },
            configuration: { type: 'string', default: 'release' },
            'build-number': { type: 'string' },
            distribution: { type: 'string' },
            team: { type: 'string' },
            'developer-id': { type: 'string' },
            'notary-profile': { type: 'string' },
        },
    })
    const root = process.cwd()
    const uno_config = loadUnoConfig(root, options.config)
    const { configuration, distribution, team } = options
    if (distribution === 'app-store') {
        options.store_team = storeTeams().find((item) => item.value === team)
        if (!options.store_team)
            fail(`No Mac App Store signing identities for team ${team}.`, { code: 'signing_failed' })
    }
    const what = {
        configuration,
        distribution,
        signing: team ? 'apple-distribution' : options['developer-id'] ? 'developer-id' : 'ad-hoc',
        ...(team && { team }),
    }
    return recordBuild(root, uno_config.dist, 'macos', what, async (dir) => {
        const built = await buildApp(root, uno_config, options, dir)
        if (options.store_team) {
            const pkg = built.app.slice(0, -4) + '.pkg'
            await step('Signing the Mac App Store package', async () => {
                await exec('productbuild', ['--sign', options.store_team.installer, '--component', built.app, '/Applications', pkg])
                await exec('pkgutil', ['--check-signature', pkg])
            })
            return { platform: 'macos', ...what, ...built, pkg }
        }
        const zip = await pack(built.app, options['notary-profile'])
        return { platform: 'macos', ...what, ...built, zip, notarized: Boolean(options['notary-profile']) }
    })
}

run(main)
