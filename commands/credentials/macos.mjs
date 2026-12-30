import { IDENTITY_KINDS } from '../../lib/apple.js'
import { savedApiKeys } from '../../lib/credentials.js'
import { fail, step } from '../../lib/output.js'
import { storePairs } from '../build/macos/sign.mjs'
import { keyWithTeam } from './ios/api-key.mjs'
import { createCertificate, listCertificates } from './ios/certificate.mjs'

// A retry after partial success reuses the first certificate. Never replace another team's identity.
export async function ensureStoreCertificates(issuer_id) {
    const key = await keyWithTeam(savedApiKeys().find((item) => item.issuerId === issuer_id))
    const { certificates } = await listCertificates('macos')
    const pair = storePairs(certificates).get(key.team)
    const created = []
    let team = key.team
    for (const [kind, identity] of [['distribution', pair?.application], ['mac-installer', pair?.installer]]) {
        if (identity) continue
        const certificate = await step(`Creating the ${IDENTITY_KINDS[kind].name} certificate`, () =>
            createCertificate(kind, issuer_id),
        )
        if (team && team !== certificate.team)
            fail('The issued certificate belongs to a different Apple team.', { code: 'invalid_credentials' })
        if (!team) {
            team = certificate.team
            await keyWithTeam(key, { found: team })
        }
        created.push(certificate)
    }
    return { team, created }
}
