import { existsSync } from 'node:fs'
import { savedApiKeys } from '../../../lib/credentials.js'
import { fail, step } from '../../../lib/output.js'
import { keyWithTeam } from '../../credentials/ios/api-key.mjs'
import { exec } from '../native.mjs'

// Resolve only an explicit request. Keep the key and its path inside the build process.
export async function notaryCredentials(team, { 'notary-profile': profile, 'notary-issuer-id': issuer }) {
    if (profile && issuer) fail('Choose only one notarization method.', { code: 'invalid_arg' })
    if (profile) return ['--keychain-profile', profile]
    if (!issuer) return
    const saved = savedApiKeys().find((key) => key.issuerId === issuer)
    if (!saved || !existsSync(saved.file))
        fail('The App Store Connect team key is missing. Import its .p8 in Build Credentials → Apple.', { code: 'no_api_key' })
    const key = await keyWithTeam(saved)
    if (!team || key.team !== team)
        fail(`The notarization key must belong to signing team ${team}.`, { code: 'invalid_credentials' })
    return ['--key', key.file, '--key-id', key.keyId, '--issuer', key.issuerId]
}

export async function notarize(dmg, credentials) {
    if (!credentials) return false
    await step('Notarizing the macOS disk image', async () => {
        let result
        try {
            result = JSON.parse(await exec('xcrun', [
                'notarytool', 'submit', dmg, ...credentials, '--wait', '--output-format', 'json',
            ]))
        } catch {
            // exec errors include the command and stderr, which can contain credential paths.
            fail('notarytool could not return a result. Check the credentials and connection before retrying.', {
                code: 'notarization_failed',
            })
        }
        if (result?.status !== 'Accepted') {
            const status = ['Invalid', 'Rejected', 'In Progress'].includes(result?.status) ? result.status : 'an unexpected status'
            const id = /^[\da-f-]{36}$/i.test(result?.id) ? ` for submission ${result.id}` : ''
            fail(`Apple returned ${status}${id}.`, { code: 'notarization_failed' })
        }
        await exec('xcrun', ['stapler', 'staple', dmg]).catch(() =>
            fail('Apple accepted the DMG, but stapler could not attach the ticket.', { code: 'notarization_failed' }),
        )
    })
    return true
}
