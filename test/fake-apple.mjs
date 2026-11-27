// Loaded with --import into a command, it stands for App Store Connect, so that the tests have Apple create
// certificates without asking it: POST /certificates signs the request with a key of its own, as Apple would, GET
// lists them and DELETE revokes. The ones it issued are in FAKE_APPLE_STATE, a JSON file, so that they last from one
// command to the next. GET /apps answers that the key is taken, and GET /bundleIds a bundle id of the team, or none
// with FAKE_APPLE_NO_BUNDLES. FAKE_APPLE_STATUS makes POST /certificates answer that status instead, and FAKE_APPLE_LOG is a
// file where each call is a line, "<method> <route>". Any other URL goes to the real fetch.
// node --test also loads this file as a test file; it has no tests, and patches nothing without FAKE_APPLE.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import forge from 'node-forge'

const TEAM = 'ABCDE12345'
const NAMES = { DEVELOPMENT: 'Apple Development: Jo Doe (FGHIJ67890)', DISTRIBUTION: `Apple Distribution: Game (${TEAM})` }

// The certificates issued and not revoked, as resources of the API.
const issued = () =>
    process.env.FAKE_APPLE_STATE && existsSync(process.env.FAKE_APPLE_STATE)
        ? JSON.parse(readFileSync(process.env.FAKE_APPLE_STATE, 'utf8'))
        : []
const save = (certificates) =>
    process.env.FAKE_APPLE_STATE && writeFileSync(process.env.FAKE_APPLE_STATE, JSON.stringify(certificates))

if (process.env.FAKE_APPLE) {
    const real = globalThis.fetch
    const answer = (status, body) =>
        new Response(body === undefined ? null : JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json' },
        })
    globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
        const { hostname, pathname, searchParams } = new URL(url)
        if (hostname !== 'api.appstoreconnect.apple.com') return real(url, { method, body })
        const route = pathname.replace(/^\/v1/, '')
        if (process.env.FAKE_APPLE_LOG) appendFileSync(process.env.FAKE_APPLE_LOG, `${method} ${route}\n`)
        if (method === 'DELETE' && route.startsWith('/certificates/')) {
            save(issued().filter((certificate) => certificate.id !== route.split('/').at(-1)))
            return answer(204)
        }
        if (method === 'GET' && route === '/apps') return answer(200, { data: [] })
        if (method === 'GET' && route === '/bundleIds') {
            return process.env.FAKE_APPLE_NO_BUNDLES
                ? answer(200, { data: [] })
                : answer(200, { data: [{ type: 'bundleIds', id: 'B1', attributes: { seedId: TEAM } }] })
        }
        if (method === 'GET' && route === '/certificates') {
            const serial = searchParams.get('filter[serialNumber]')
            return answer(200, {
                data: issued().filter((certificate) => !serial || certificate.attributes.serialNumber === serial),
            })
        }
        if (method !== 'POST' || route !== '/certificates') return answer(404, { errors: [{ title: 'Not found' }] })
        const status = Number(process.env.FAKE_APPLE_STATUS)
        if (status) return answer(status, { errors: [{ title: 'Refused', detail: 'You already have a current certificate' }] })

        const { attributes } = JSON.parse(body).data
        const request = forge.pki.certificationRequestFromPem(attributes.csrContent)
        const authority = forge.pki.rsa.generateKeyPair(1024)
        const certificate = forge.pki.createCertificate()
        certificate.publicKey = request.publicKey
        certificate.serialNumber = `7f${Math.random().toString(16).slice(2, 10)}`
        certificate.validity.notBefore = new Date(Date.now() - 864e5)
        certificate.validity.notAfter = new Date(Date.now() + 365 * 864e5)
        certificate.setSubject([
            { name: 'commonName', value: NAMES[attributes.certificateType] },
            { name: 'organizationalUnitName', value: TEAM },
        ])
        certificate.setIssuer([{ name: 'commonName', value: 'Fake Apple' }])
        certificate.sign(authority.privateKey, forge.md.sha256.create())
        const der = forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes()
        const resource = {
            type: 'certificates',
            id: `CERT${String(issued().length + 1).padStart(6, '0')}`,
            attributes: {
                serialNumber: certificate.serialNumber.toUpperCase(),
                certificateContent: forge.util.encode64(der),
                expirationDate: certificate.validity.notAfter.toISOString(),
            },
        }
        save([...issued(), resource])
        return answer(201, { data: resource })
    }
}
