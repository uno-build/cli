// Loaded with --import into a command, it stands for App Store Connect, so that the tests never ask the real one:
//
//   GET /apps                   an app, of the bundle id of filter[bundleId], or none with FAKE_APPLE_NO_APP
//   GET /builds                 none, or one with FAKE_APPLE_BUILD_TAKEN, as for a build number taken; with include, as
//                               builds.mjs lists them, two builds of 1.0.0, 8 processing and 7 in TestFlight and in
//                               review for the App Store, or none with FAKE_APPLE_NO_BUILDS
//   GET /bundleIds              a bundle id of the team, with the identifier of filter[identifier], or none with
//                               FAKE_APPLE_NO_BUNDLES; its id is B:<identifier>
//   POST /bundleIds             registers one, or answers that it is not available with FAKE_APPLE_BUNDLE_TAKEN, as when
//                               another team has it
//   GET /devices                an enabled iPhone, or none with FAKE_APPLE_NO_DEVICES
//   POST /certificates          signs the request with a key of its own, as Apple would, or answers FAKE_APPLE_STATUS
//   GET /certificates           the ones issued, or the one of filter[serialNumber]
//   DELETE /certificates/<id>   revokes one
//   GET /profiles               the ones made, or those of filter[name]
//   POST /profiles              a profile, signed as Apple's are, for the certificate and the bundle id given
//   DELETE /profiles/<id>       deletes one
//
// The certificates issued and not revoked are in FAKE_APPLE_STATE, a JSON file, and the profiles made in that file with
// .profiles after its name, so that they last from one command to the next. FAKE_APPLE_UNREACHABLE fails every call, as
// without a network. FAKE_APPLE_LOG is a file where each call is a line, "<method> <route>". Any other URL goes to the real
// fetch. node --test also loads this file as a test file; it has no tests, and patches nothing without FAKE_APPLE.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import forge from 'node-forge'

const TEAM = 'ABCDE12345'
const NAMES = {
    DEVELOPMENT: 'Apple Development: Jo Doe (FGHIJ67890)',
    DISTRIBUTION: `Apple Distribution: Game (${TEAM})`,
    MAC_INSTALLER_DISTRIBUTION: `3rd Party Mac Developer Installer: Game (${TEAM})`,
}
const DEVICE = { udid: '00008150-000168A61445401C', name: 'iPhone' }

// The certificates issued and not revoked, as resources of the API.
const issued = () =>
    process.env.FAKE_APPLE_STATE && existsSync(process.env.FAKE_APPLE_STATE)
        ? JSON.parse(readFileSync(process.env.FAKE_APPLE_STATE, 'utf8'))
        : []
const save = (certificates) =>
    process.env.FAKE_APPLE_STATE && writeFileSync(process.env.FAKE_APPLE_STATE, JSON.stringify(certificates))

// The profiles made and not deleted, as resources of the API.
const PROFILES = () => process.env.FAKE_APPLE_STATE && `${process.env.FAKE_APPLE_STATE}.profiles`
const made = () => (PROFILES() && existsSync(PROFILES()) ? JSON.parse(readFileSync(PROFILES(), 'utf8')) : [])
const keepProfiles = (profiles) => PROFILES() && writeFileSync(PROFILES(), JSON.stringify(profiles))

const answer = (status, body) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })
const der = (certificate) => forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes()

// A certificate for the key of a request, of the type given, signed by a key of its own.
function issueCertificate({ csrContent, certificateType }) {
    const request = forge.pki.certificationRequestFromPem(csrContent)
    const authority = forge.pki.rsa.generateKeyPair(1024)
    const certificate = forge.pki.createCertificate()
    certificate.publicKey = request.publicKey
    certificate.serialNumber = `7f${Math.random().toString(16).slice(2, 10)}`
    certificate.validity.notBefore = new Date(Date.now() - 864e5)
    certificate.validity.notAfter = new Date(Date.now() + 365 * 864e5)
    certificate.setSubject([
        { name: 'commonName', value: NAMES[certificateType] },
        { name: 'organizationalUnitName', value: TEAM },
    ])
    certificate.setIssuer([{ name: 'commonName', value: 'Fake Apple' }])
    certificate.sign(authority.privateKey, forge.md.sha256.create())
    return {
        type: 'certificates',
        id: `CERT${String(issued().length + 1).padStart(6, '0')}`,
        attributes: {
            serialNumber: certificate.serialNumber.toUpperCase(),
            certificateContent: forge.util.encode64(der(certificate)),
            expirationDate: certificate.validity.notAfter.toISOString(),
        },
    }
}

// A provisioning profile as Apple makes them: a plist signed in CMS, here by a key of its own.
function issueProfile({ attributes, relationships }) {
    const certificate = issued().find(({ id }) => id === relationships.certificates.data[0].id)
    const identifier = relationships.bundleId.data.id.slice(2)
    const development = attributes.profileType === 'IOS_APP_DEVELOPMENT'
    const devices = relationships.devices
        ? `<key>ProvisionedDevices</key><array><string>${DEVICE.udid}</string></array>`
        : ''
    const expires = new Date(Date.now() + 365 * 864e5)
    const uuid = crypto.randomUUID()
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Name</key><string>${attributes.name}</string>
<key>UUID</key><string>${uuid}</string>
<key>ExpirationDate</key><date>${expires.toISOString().replace(/\.\d+Z$/, 'Z')}</date>
<key>DeveloperCertificates</key><array><data>${certificate.attributes.certificateContent}</data></array>
<key>Entitlements</key><dict>
<key>application-identifier</key><string>${TEAM}.${identifier}</string>
<key>get-task-allow</key>${development ? '<true/>' : '<false/>'}
</dict>
${devices}
</dict></plist>`
    const keys = forge.pki.rsa.generateKeyPair(1024)
    const signer = forge.pki.createCertificate()
    signer.publicKey = keys.publicKey
    signer.serialNumber = '01'
    signer.validity.notBefore = new Date(Date.now() - 864e5)
    signer.validity.notAfter = expires
    signer.setSubject([{ name: 'commonName', value: 'Fake Apple' }])
    signer.setIssuer([{ name: 'commonName', value: 'Fake Apple' }])
    signer.sign(keys.privateKey, forge.md.sha256.create())
    const signed = forge.pkcs7.createSignedData()
    signed.content = forge.util.createBuffer(plist, 'utf8')
    signed.addCertificate(signer)
    signed.addSigner({ key: keys.privateKey, certificate: signer, digestAlgorithm: forge.pki.oids.sha256 })
    signed.sign()
    return {
        type: 'profiles',
        id: `PROF-${attributes.profileType}`,
        attributes: {
            name: attributes.name,
            uuid,
            profileState: 'ACTIVE',
            expirationDate: expires.toISOString(),
            profileContent: forge.util.encode64(forge.asn1.toDer(signed.toAsn1()).getBytes()),
        },
    }
}

// The builds of the app, as GET /builds gives them with the resources they refer to.
const one = (type, id) => ({ data: { type, id } })
const BUILD_LIST = {
    data: [
        {
            type: 'builds',
            id: 'BUILD8',
            attributes: { version: '8', uploadedDate: '2026-11-28T10:00:00.000Z', expired: false, processingState: 'PROCESSING' },
            relationships: { preReleaseVersion: one('preReleaseVersions', 'PRE1'), buildBetaDetail: one('buildBetaDetails', 'BETA8') },
        },
        {
            type: 'builds',
            id: 'BUILD7',
            attributes: {
                version: '7',
                uploadedDate: '2026-11-27T10:00:00.000Z',
                expirationDate: '2027-02-25T10:00:00.000Z',
                expired: false,
                processingState: 'VALID',
            },
            relationships: {
                preReleaseVersion: one('preReleaseVersions', 'PRE1'),
                buildBetaDetail: one('buildBetaDetails', 'BETA7'),
                appStoreVersion: one('appStoreVersions', 'VERSION1'),
            },
        },
    ],
    included: [
        { type: 'preReleaseVersions', id: 'PRE1', attributes: { version: '1.0.0' } },
        { type: 'buildBetaDetails', id: 'BETA8', attributes: { internalBuildState: 'PROCESSING', externalBuildState: 'PROCESSING' } },
        { type: 'buildBetaDetails', id: 'BETA7', attributes: { internalBuildState: 'IN_BETA_TESTING', externalBuildState: 'READY_FOR_BETA_SUBMISSION' } },
        { type: 'appStoreVersions', id: 'VERSION1', attributes: { versionString: '1.0.0', appVersionState: 'WAITING_FOR_REVIEW' } },
    ],
}

const ROUTES = {
    'GET /apps': (params) =>
        answer(200, {
            data:
                process.env.FAKE_APPLE_NO_APP && params.get('filter[bundleId]')
                    ? []
                    : [{ type: 'apps', id: 'APP1', attributes: { name: 'Game', bundleId: params.get('filter[bundleId]') } }],
        }),
    'GET /builds': (params) => {
        if (params.get('include')) return answer(200, process.env.FAKE_APPLE_NO_BUILDS ? { data: [] } : BUILD_LIST)
        return answer(200, {
            data: process.env.FAKE_APPLE_BUILD_TAKEN ? [{ type: 'builds', id: 'BUILD1', attributes: { version: '1' } }] : [],
        })
    },
    'GET /bundleIds': (params) => {
        if (process.env.FAKE_APPLE_NO_BUNDLES) return answer(200, { data: [] })
        const identifier = params.get('filter[identifier]') ?? 'com.example.game'
        return answer(200, {
            data: [{ type: 'bundleIds', id: `B:${identifier}`, attributes: { identifier, seedId: TEAM } }],
        })
    },
    'POST /bundleIds': (_params, body) => {
        const { identifier } = JSON.parse(body).data.attributes
        if (process.env.FAKE_APPLE_BUNDLE_TAKEN) {
            return answer(409, {
                errors: [
                    {
                        title: 'There is a problem with the request entity',
                        detail: `An App ID with Identifier '${identifier}' is not available. Please enter a different string.`,
                    },
                ],
            })
        }
        return answer(201, { data: { type: 'bundleIds', id: `B:${identifier}`, attributes: { identifier, seedId: TEAM } } })
    },
    'GET /devices': () =>
        answer(200, {
            data: process.env.FAKE_APPLE_NO_DEVICES
                ? []
                : [{ type: 'devices', id: 'D1', attributes: { ...DEVICE, platform: 'IOS', status: 'ENABLED' } }],
        }),
    'GET /certificates': (params) => {
        const serial = params.get('filter[serialNumber]')
        return answer(200, {
            data: issued().filter((certificate) => !serial || certificate.attributes.serialNumber === serial),
        })
    },
    'POST /certificates': (_params, body) => {
        const { attributes } = JSON.parse(body).data
        const status = Number(attributes.certificateType === 'MAC_INSTALLER_DISTRIBUTION'
            ? process.env.FAKE_INSTALLER_STATUS : process.env.FAKE_APPLE_STATUS)
        if (status) {
            return answer(status, { errors: [{ title: 'Refused', detail: 'You already have a current certificate' }] })
        }
        const resource = issueCertificate(attributes)
        save([...issued(), resource])
        return answer(201, { data: resource })
    },
    'GET /profiles': (params) => {
        const name = params.get('filter[name]')
        return answer(200, { data: made().filter((profile) => !name || profile.attributes.name === name) })
    },
    'POST /profiles': (_params, body) => {
        const profile = issueProfile(JSON.parse(body).data)
        keepProfiles([...made(), profile])
        return answer(201, { data: profile })
    },
}

if (process.env.FAKE_APPLE) {
    const real = globalThis.fetch
    globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
        const { hostname, pathname, searchParams } = new URL(url)
        if (hostname !== 'api.appstoreconnect.apple.com') return real(url, { method, body })
        if (process.env.FAKE_APPLE_UNREACHABLE) {
            throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.appstoreconnect.apple.com') })
        }
        const route = pathname.replace(/^\/v1/, '')
        if (process.env.FAKE_APPLE_LOG) appendFileSync(process.env.FAKE_APPLE_LOG, `${method} ${route}\n`)
        if (method === 'DELETE' && route.startsWith('/profiles/')) {
            keepProfiles(made().filter((profile) => profile.id !== route.split('/').at(-1)))
            return answer(204)
        }
        if (method === 'DELETE' && route.startsWith('/certificates/')) {
            save(issued().filter((certificate) => certificate.id !== route.split('/').at(-1)))
            return answer(204)
        }
        const handler = ROUTES[`${method} ${route}`]
        return handler ? handler(searchParams, body) : answer(404, { errors: [{ title: 'Not found' }] })
    }
}
