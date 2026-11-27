// Loaded with --import into a command, it stands for App Store Connect, so that the tests have Apple create
// certificates without asking it: POST /certificates signs the request with a key of its own, as Apple would, and
// DELETE revokes. FAKE_APPLE_STATUS makes POST /certificates answer that status instead, and FAKE_APPLE_LOG is a
// file where each call is a line, "<method> <route>". Any other URL goes to the real fetch.
// node --test also loads this file as a test file; it has no tests, and patches nothing without FAKE_APPLE.
import { appendFileSync } from 'node:fs'
import process from 'node:process'
import forge from 'node-forge'

const TEAM = 'ABCDE12345'
const NAMES = { DEVELOPMENT: 'Apple Development: Jo Doe (FGHIJ67890)', DISTRIBUTION: `Apple Distribution: Game (${TEAM})` }

if (process.env.FAKE_APPLE) {
    const real = globalThis.fetch
    const answer = (status, body) =>
        new Response(body === undefined ? null : JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json' },
        })
    globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
        const { hostname, pathname } = new URL(url)
        if (hostname !== 'api.appstoreconnect.apple.com') return real(url, { method, body })
        const route = pathname.replace(/^\/v1/, '')
        if (process.env.FAKE_APPLE_LOG) appendFileSync(process.env.FAKE_APPLE_LOG, `${method} ${route}\n`)
        if (method === 'DELETE' && route.startsWith('/certificates/')) return answer(204)
        if (method !== 'POST' || route !== '/certificates') return answer(404, { errors: [{ title: 'Not found' }] })
        const status = Number(process.env.FAKE_APPLE_STATUS)
        if (status) return answer(status, { errors: [{ title: 'Refused', detail: 'You already have a current certificate' }] })

        const { attributes } = JSON.parse(body).data
        const request = forge.pki.certificationRequestFromPem(attributes.csrContent)
        const authority = forge.pki.rsa.generateKeyPair(1024)
        const certificate = forge.pki.createCertificate()
        certificate.publicKey = request.publicKey
        certificate.serialNumber = '7f3a'
        certificate.validity.notBefore = new Date(Date.now() - 864e5)
        certificate.validity.notAfter = new Date(Date.now() + 365 * 864e5)
        certificate.setSubject([
            { name: 'commonName', value: NAMES[attributes.certificateType] },
            { name: 'organizationalUnitName', value: TEAM },
        ])
        certificate.setIssuer([{ name: 'commonName', value: 'Fake Apple' }])
        certificate.sign(authority.privateKey, forge.md.sha256.create())
        const der = forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes()
        return answer(201, {
            data: {
                type: 'certificates',
                id: 'CERT000001',
                attributes: {
                    certificateContent: forge.util.encode64(der),
                    expirationDate: certificate.validity.notAfter.toISOString(),
                },
            },
        })
    }
}
