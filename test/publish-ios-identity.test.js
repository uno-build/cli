import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import forge from 'node-forge'
import {
    createKeyAndRequest,
    createP12,
    readCertificate,
    readP12,
} from '../commands/publish/ios/identity.mjs'

// A certificate like the ones Apple issues, signed by its own key instead: the name in UTF-8, the
// team in the organizational unit.
function fakeAppleCertificate(key_pem) {
    const key = forge.pki.privateKeyFromPem(key_pem)
    const certificate = forge.pki.createCertificate()
    certificate.publicKey = forge.pki.setRsaPublicKey(key.n, key.e)
    certificate.serialNumber = '01'
    certificate.validity.notBefore = new Date()
    certificate.validity.notAfter = new Date(Date.now() + 86_400_000)
    const subject = [
        {
            name: 'commonName',
            value: 'Apple Distribution: José Test (TEAM123456)',
            valueTagClass: forge.asn1.Type.UTF8,
        },
        { name: 'organizationalUnitName', value: 'TEAM123456' },
    ]
    certificate.setSubject(subject)
    certificate.setIssuer(subject)
    certificate.sign(key, forge.md.sha256.create())
    return Buffer.from(
        forge.asn1.toDer(forge.pki.certificateToAsn1(certificate)).getBytes(),
        'binary',
    )
}

describe('createKeyAndRequest', () => {
    test('makes an RSA key and a request signed by it', () => {
        const { keyPem, requestPem } = createKeyAndRequest()
        assert.match(keyPem, /^-----BEGIN RSA PRIVATE KEY-----/)
        const request = forge.pki.certificationRequestFromPem(requestPem)
        assert.ok(request.verify())
        assert.equal(request.publicKey.n.bitLength(), 2048)
        assert.equal(
            request.publicKey.n.toString(16),
            forge.pki.privateKeyFromPem(keyPem).n.toString(16),
        )
    })
})

describe('readCertificate', () => {
    test('reads the SHA-1, the name in UTF-8 and the team', () => {
        const der = fakeAppleCertificate(createKeyAndRequest().keyPem)
        const { sha1, name, team } = readCertificate(der)
        assert.equal(sha1, createHash('sha1').update(der).digest('hex').toUpperCase())
        assert.equal(name, 'Apple Distribution: José Test (TEAM123456)')
        assert.equal(team, 'TEAM123456')
    })
})

describe('createP12', () => {
    test('keeps the key and the certificate, with 3DES, behind the password', () => {
        const { keyPem } = createKeyAndRequest()
        const { certificate } = readCertificate(fakeAppleCertificate(keyPem))
        const der = createP12(keyPem, certificate, 'secret')

        const p12 = forge.pkcs12.pkcs12FromAsn1(
            forge.asn1.fromDer(forge.util.createBuffer(der.toString('binary'))),
            'secret',
        )
        const [key_bag] = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
            forge.pki.oids.pkcs8ShroudedKeyBag
        ]
        const [certificate_bag] = p12.getBags({ bagType: forge.pki.oids.certBag })[
            forge.pki.oids.certBag
        ]
        assert.equal(key_bag.key.n.toString(16), forge.pki.privateKeyFromPem(keyPem).n.toString(16))
        assert.equal(certificate_bag.cert.serialNumber, '01')
        assert.throws(() =>
            forge.pkcs12.pkcs12FromAsn1(
                forge.asn1.fromDer(forge.util.createBuffer(der.toString('binary'))),
                'wrong',
            ),
        )
    })
})

describe('readP12', () => {
    test('reads its certificate: the serial number as Apple gives it, the SHA-1, the name and the team', () => {
        const { keyPem } = createKeyAndRequest()
        const certificate_der = fakeAppleCertificate(keyPem)
        const { certificate } = readCertificate(certificate_der)
        const der = createP12(keyPem, certificate, 'secret')
        const read = readP12(der, 'secret')
        // The serial number 01, without its leading zero.
        assert.equal(read.serialNumber, '1')
        assert.equal(
            read.sha1,
            createHash('sha1').update(certificate_der).digest('hex').toUpperCase(),
        )
        assert.equal(read.name, 'Apple Distribution: José Test (TEAM123456)')
        assert.equal(read.team, 'TEAM123456')
        assert.ok(read.expires > new Date())
    })

    test('fails with a wrong password', () => {
        const { keyPem } = createKeyAndRequest()
        const { certificate } = readCertificate(fakeAppleCertificate(keyPem))
        const der = createP12(keyPem, certificate, 'secret')
        assert.throws(() => readP12(der, 'wrong'), /could not be opened/)
    })

    test('fails when its key is not the one of its certificate', () => {
        const { certificate } = readCertificate(fakeAppleCertificate(createKeyAndRequest().keyPem))
        const der = createP12(createKeyAndRequest().keyPem, certificate, 'secret')
        assert.throws(() => readP12(der, 'secret'), /not the one of its certificate/)
    })
})
