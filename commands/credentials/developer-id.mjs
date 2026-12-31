import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CERTIFICATES_URL, identityKind } from '../../lib/apple.js'
import { developerRequest } from '../../lib/credentials.js'
import { fail } from '../../lib/output.js'
import { createKeyAndRequest, createP12, readCertificate, serialNumber } from '../publish/ios/identity.mjs'
import { keepCertificate } from './ios/certificate.mjs'

const invalid = (message) => fail(message, { code: 'invalid_credentials' })

// Apple issues Developer ID Application in the portal. The private key never goes there.
export async function developerIdRequest(team, file) {
    const request = await developerRequest(team, file ? undefined : createKeyAndRequest)
    if (!file) {
        if (process.env.UNO_DEVELOPER_ID_SESSION) return { team, csr: request.csr }
        return {
            team,
            csr: request.csr,
            portal: `${CERTIFICATES_URL}/add`,
            instructions: 'As Account Holder, select Developer ID Application, upload only the .certSigningRequest and download the .cer.',
            finish: `uno credentials macos certificate create developer-id --team ${team} --cer <file.cer>`,
        }
    }

    let leaf, parsed
    try {
        leaf = new X509Certificate(readFileSync(file))
        parsed = readCertificate(leaf.raw)
    } catch {
        invalid('Could not read the .cer. Choose the certificate downloaded from Apple.')
    }
    const { name, sha1, certificate } = parsed
    if (identityKind(name) !== 'developer-id' || leaf.ca || !certificate.getExtension({ id: '1.2.840.113635.100.6.1.13' }))
        invalid('Choose a Developer ID Application certificate.')
    if (parsed.team !== team || !name.endsWith(`(${team})`))
        invalid(`Choose the Developer ID Application certificate for team ${team}.`)
    const { notBefore, notAfter } = certificate.validity
    if (!(notBefore <= Date.now() && Date.now() < notAfter))
        invalid('The certificate has expired or is not valid yet.')
    if (!leaf.checkPrivateKey(createPrivateKey(request.keyPem)))
        invalid('The certificate does not match this signing request. Choose the .cer Apple issued for this file.')

    const password = randomBytes(16).toString('hex')
    const saved = await keepCertificate({
        kind: 'developer-id', name, sha1, team, expires: notAfter,
        serialNumber: serialNumber(certificate.serialNumber),
        password, p12: createP12(request.keyPem, certificate, password),
    })
    await request.clear()
    return saved
}
