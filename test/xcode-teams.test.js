import assert from 'node:assert/strict'
import { test } from 'node:test'
import forge from 'node-forge'
import { teamArg } from '../commands/build/ios/args.mjs'
import { xcodeTeams } from '../commands/run/teams.mjs'

function preferences(accounts, last, certificates) {
    return (command, args) => {
        if (command === 'security') return { status: certificates ? 0 : 1, stdout: certificates }
        if (command === 'defaults') return { status: 0, stdout: '<plist/>' }
        const values = {
            IDEProvisioningTeamByIdentifier: JSON.stringify(accounts),
            IDEProvisioningTeamManagerLastSelectedTeamID: last,
        }
        const stdout = values[args[1]]
        return { status: stdout === undefined ? 1 : 0, stdout }
    }
}

test('a remembered Xcode team is available to Run and all three Build dialog distributions', () => {
    for (const accounts of [{}, undefined]) {
        const list = () => xcodeTeams(preferences(accounts, 'ABC1234567\n'))
        const team = teamArg(() => true, list)
        assert.equal(team.options()[0].value, 'ABC1234567')
        for (const distribution of ['app-development', 'app-store', 'ad-hoc']) {
            assert.equal(team.default({ distribution }), 'ABC1234567')
            assert.equal(team.options({ distribution })[0].value, 'ABC1234567')
        }
        assert.throws(() => team.options({ distribution: 'enterprise' }), /could not verify/)
    }
})

test('Xcode accounts take precedence over a stale selection and retain free team restrictions', () => {
    const personal = { teamID: 'DEV1234567', teamName: 'Personal', isFreeProvisioningTeam: true }
    const studio = { teamID: 'ORG1234567', teamName: 'Studio' }
    const accounts = { first: [personal, studio], second: [studio] }
    const team = teamArg(() => true, () => xcodeTeams(preferences(accounts, 'OLD1234567')))
    assert.deepEqual(team.options().map((item) => item.label), ['Personal', 'Studio'])
    for (const distribution of ['app-store', 'ad-hoc']) {
        assert.deepEqual(team.options({ distribution }).map((item) => item.value), [studio.teamID])
    }
})

test('a missing or malformed team ID never becomes a signing option', () => {
    for (const last of [undefined, '', 'invalid']) {
        assert.deepEqual(xcodeTeams(preferences({}, last)), [])
    }
})

test('the remembered team takes its display name only from a matching certificate', () => {
    const keys = forge.pki.rsa.generateKeyPair(1024)
    function certificate(id, name) {
        const cert = forge.pki.createCertificate()
        cert.publicKey = keys.publicKey
        cert.setSubject([
            { shortName: 'OU', value: id },
            { shortName: 'O', value: name },
        ])
        cert.sign(keys.privateKey)
        return forge.pki.certificateToPem(cert)
    }
    const other = certificate('ORG1234567', 'Other')
    const matching = certificate('DEV1234567', 'Studio')
    const list = (pem) => xcodeTeams(preferences({}, 'DEV1234567', pem))
    const team = teamArg(() => true, () => list(other + matching))
    assert.equal(team.options()[0].label, 'Studio')
    assert.deepEqual(team.options()[0].aliases, ['Studio'])
    for (const distribution of ['app-store', 'ad-hoc']) {
        assert.equal(team.options({ distribution })[0].label, 'Studio')
    }
    const unknown = teamArg(() => true, () => list(other))
    assert.equal(unknown.options()[0].label, 'Last selected Xcode team')
})
