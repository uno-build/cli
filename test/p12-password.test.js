import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import forge from 'node-forge'
import { p12Opens } from '../lib/apple.js'
import { P12_PASSWORD_ARG } from '../commands/build/ios/args.mjs'

// A .p12 with a self-signed certificate, encrypted with 3DES as node-forge writes it.
function makeP12(password) {
    const keys = forge.pki.rsa.generateKeyPair(1024)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.validity.notBefore = new Date()
    cert.validity.notAfter = new Date(Date.now() + 86400000)
    cert.sign(keys.privateKey)
    const asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, {
        algorithm: '3des',
    })
    const file = join(mkdtempSync(join(tmpdir(), 'uno-p12-')), 'identity.p12')
    writeFileSync(file, Buffer.from(forge.asn1.toDer(asn1).getBytes(), 'binary'))
    return file
}

const file = makeP12('secret')

test('a .p12 opens only with its password', () => {
    assert.equal(p12Opens(file, 'secret'), true)
    assert.equal(p12Opens(file, 'wrong'), false)
    assert.equal(p12Opens(join(tmpdir(), 'none.p12'), ''), undefined)
})

test('the TUI asks the password of a .p12 that does not open without one, and checks it', () => {
    const saved = process.env.UNO_IDENTITY_PASSWORD
    delete process.env.UNO_IDENTITY_PASSWORD
    try {
        const args = { 'identity-p12': file }
        assert.equal(P12_PASSWORD_ARG.ask(args), true)
        assert.equal(P12_PASSWORD_ARG.validate('secret', args), true)
        assert.match(P12_PASSWORD_ARG.validate('wrong', args), /Wrong password/)
        process.env.UNO_IDENTITY_PASSWORD = 'secret'
        assert.equal(P12_PASSWORD_ARG.ask(args), false)
        process.env.UNO_IDENTITY_PASSWORD = 'wrong'
        assert.equal(P12_PASSWORD_ARG.ask(args), true)
    } finally {
        if (saved === undefined) delete process.env.UNO_IDENTITY_PASSWORD
        else process.env.UNO_IDENTITY_PASSWORD = saved
    }
})
