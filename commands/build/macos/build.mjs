import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { recordBuild } from '../../../lib/builds.js'
import { fail, run, step } from '../../../lib/output.js'
import { loadUnoConfig } from '../../bundle/config.mjs'
import { listCertificates } from '../../credentials/ios/certificate.mjs'
import { appName } from '../apple.mjs'
import { exec } from '../native.mjs'
import { buildApp, requireMac } from './app.mjs'
import { createDmg } from './dmg.mjs'
import { notarize, notaryCredentials } from './notary.mjs'
import { developerIdentity, storeTeams, withMacIdentity } from './sign.mjs'

async function diskImage(app, title, options) {
    const dmg = await step('Creating the macOS disk image', () => createDmg(app, title))
    await step('Signing the macOS disk image', async () => {
        await withMacIdentity(options.developer_certificate, (keychain) =>
            exec('codesign', [
                '--sign', options['developer-id'], '--timestamp',
                ...(keychain ? ['--keychain', keychain] : []), dmg,
            ]),
        )
        await exec('codesign', ['--verify', '--strict', dmg])
    })
    return { dmg, notarized: await notarize(dmg, options.notary) }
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
            signing: { type: 'string' },
            'developer-id': { type: 'string' },
            'notary-profile': { type: 'string' },
            'notary-issuer-id': { type: 'string' },
        },
    })
    const root = process.cwd()
    const uno_config = loadUnoConfig(root, options.config)
    const { configuration, distribution, team, signing } = options
    const certificates = signing === 'managed' ? (await listCertificates('macos')).certificates : undefined
    if (distribution === 'app-store') {
        options.store_team = storeTeams({ signing, certificates }).find((item) =>
            item.value === team || item.aliases.includes(team),
        )
        if (!options.store_team)
            fail(`No Mac App Store signing identities for team ${team}.`, { code: 'signing_failed' })
    }
    if (distribution === 'developer-id') {
        const identity = developerIdentity(signing, options['developer-id'], certificates)
        options['developer-id'] = identity.value
        options.developer_certificate = identity.id
        options.developer_team = identity.team
        options.notary = await notaryCredentials(identity.team, options)
    }
    const what = {
        configuration,
        distribution,
        signing: team ? 'apple-distribution' : options['developer-id'] ? 'developer-id' : 'ad-hoc',
        ...(signing && { team: options.store_team?.value ?? options.developer_team, signingSource: signing }),
    }
    return recordBuild(root, uno_config.dist, 'macos', what, async (dir) => {
        const built = await buildApp(root, uno_config, options, dir)
        if (distribution === 'local') return { platform: 'macos', ...what, ...built }
        if (options.store_team) {
            const pkg = built.app.slice(0, -4) + '.pkg'
            const { installer } = options.store_team
            await step('Signing the Mac App Store package', async () => {
                await withMacIdentity(installer.id, (keychain) =>
                    exec('productbuild', [
                        ...(keychain ? ['--keychain', keychain] : []),
                        '--sign', installer.name, '--component', built.app, '/Applications', pkg,
                    ]),
                )
                await exec('pkgutil', ['--check-signature', pkg])
            })
            return { platform: 'macos', ...what, ...built, pkg }
        }
        const image = await diskImage(built.app, appName(uno_config) ?? path.basename(root), options)
        return { platform: 'macos', ...what, ...built, ...image }
    })
}

run(main)
