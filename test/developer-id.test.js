import assert from 'node:assert/strict'
import childProcess, { spawnSync } from 'node:child_process'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import forge from 'node-forge'
import { check, parseFlags, resolveArgs } from '../lib/args.js'
import { setOutput } from '../lib/output.js'
import { optionsOf, walk } from '../tui/lib/questions.js'
import { revealCommands } from '../tui/lib/reveal.js'
import { fakeStdout } from './helpers.js'

const home = mkdtempSync(join(tmpdir(), 'uno-developer-id-'))
const project = join(home, 'game')
mkdirSync(project)
const previous = { ...process.env }
Object.assign(process.env, {
    HOME: home, USERPROFILE: home, PATH: home + delimiter + previous.PATH,
    FAKE_APPLE: '1', FAKE_APPLE_LOG: join(home, 'apple.log'),
    NODE_OPTIONS: `--import=${join(import.meta.dirname, 'fake-apple.mjs')}`,
})
delete process.env.UNO_CERTIFICATE_PASSWORD
delete process.env.UNO_DEVELOPER_ID_SESSION
after(() => {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key]
    Object.assign(process.env, previous)
    rmSync(home, { recursive: true, force: true })
})
const { addCredential, CREDENTIALS_DIR, savedCertificates } = await import('../lib/credentials.js')
const { createBuildWorkflow } = await import('../tui/lib/build.js')
const { CERTIFICATES_URL } = await import('../lib/apple.js')
const { createCertificateArgs } = await import('../tui/lib/credentials.js')
const { developerIdentity, withMacIdentity } = await import('../commands/build/macos/sign.mjs')
const { notaryCredentials, notarize } = await import('../commands/build/macos/notary.mjs')
const { ARGS } = await import('../commands/build/args.mjs')
const { readP12 } = await import('../commands/publish/ios/identity.mjs')
const team = 'ABCDE12345'
const other = 'OTHER98765'
const direct = { platform: 'macos', distribution: 'developer-id' }
const cer = join(home, 'Developer ID.cer')
const command = ['credentials', 'macos', 'certificate', 'create', 'developer-id', '--team', team]
const authority = forge.pki.rsa.generateKeyPair(1024)

function execute(args, env = {}) {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, '../bin/uno.js'), ...args], {
        cwd: project, encoding: 'utf8', env: { ...process.env, ...env, UNO_OUTPUT: 'ndjson' },
    })
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE KEY|"password"|private[\\/]/)
    const last = JSON.parse(result.stdout.trim().split('\n').at(-1))
    if (result.status !== 0) throw Object.assign(new Error(last.message), { code: last.code })
    return last
}

function issue(csr, { owner = team, kind = 'Developer ID Application', from = -1, to = 1, oid = true } = {}) {
    const request = forge.pki.certificationRequestFromPem(readFileSync(csr, 'utf8'))
    assert.ok(request.verify())
    const cert = forge.pki.createCertificate()
    cert.publicKey = request.publicKey
    cert.serialNumber = '007fa1'
    cert.validity.notBefore = new Date(Date.now() + from * 864e5)
    cert.validity.notAfter = new Date(Date.now() + to * 864e5)
    cert.setSubject([
        { name: 'commonName', value: `${kind}: Studio (${owner})` },
        { name: 'organizationalUnitName', value: owner },
    ])
    cert.setIssuer([{ name: 'commonName', value: 'Fake Apple' }])
    if (oid) cert.setExtensions([{ id: '1.2.840.113635.100.6.1.13', value: '\x05\x00' }])
    cert.sign(authority.privateKey, forge.md.sha256.create())
    writeFileSync(cer, forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary')
}

function resolveBuild(...flags) {
    const argv = ['macos', ...flags, '--config', 'package.json']
    return resolveArgs(ARGS, parseFlags(ARGS, { argv, command: 'build' }))
}

beforeEach(() => {
    assert.equal(CREDENTIALS_DIR, join(home, '.uno/credentials'))
    rmSync(join(home, '.uno'), { recursive: true, force: true })
    if (process.platform !== 'win32') fakeTool('security', 'exit 0')
})

function provision() {
    issue(execute(command).data.csr)
    execute([...command, '--cer', cer])
    return savedCertificates('macos')[0]
}

const fakeTool = (name, body) => writeFileSync(join(home, name), '#!/bin/sh\n' + body, { mode: 0o755 })

test('Apple links and the CSR link open the right destinations without advancing the wizard', async (t) => {
    const env = process.env
    process.env = { ...env, DISPLAY: ':0', SSH_CONNECTION: '', SSH_TTY: '' }
    const spawn = t.mock.method(childProcess, 'spawn', () => Object.assign(new EventEmitter(), { unref() {} }))
    syncBuiltinESMExports()
    t.after(() => {
        spawn.mock.restore()
        syncBuiltinESMExports()
        process.env = env
    })
    const csr = join(home, 'Test Team.certSigningRequest')
    const run = t.mock.fn(async () => ({ data: { team, csr } }))
    for (const args of [createCertificateArgs([], run), createBuildWorkflow(project, run).args]) {
        const back = t.mock.fn()
        const abort = new AbortController()
        const cancel = () => abort.abort()
        t.after(cancel)
        const calls = run.mock.callCount()
        assert.equal(args['developer-team'].wizard(back, cancel).openPortal, undefined)
        const manual = args['team-id'].wizard(back, cancel)
        manual.openPortal()
        assert.equal(spawn.mock.calls.at(-1).arguments[1].at(-1), 'https://developer.apple.com/account/')
        assert.equal(run.mock.callCount(), calls)
        const wizard = args.cer.wizard(back, cancel, { 'team-id': team }, abort.signal)
        const { command, args: flags } = revealCommands(csr)[0]
        wizard.openPortal()
        assert.equal(spawn.mock.calls.at(-1).arguments[1].at(-1), 'https://developer.apple.com/account/resources/certificates')
        assert.equal(wizard.page, 1)
        assert.equal(run.mock.callCount(), calls)
        wizard.next()
        assert.equal(wizard.page, 2)
        assert.equal(wizard.csr, undefined)
        assert.equal(wizard.showRequest, undefined)
        wizard.next()
        assert.equal(wizard.page, 2)
        assert.equal(run.mock.callCount(), calls)
        await Promise.all([wizard.generate(), wizard.generate()])
        assert.equal(run.mock.callCount(), calls + 1)
        wizard.showRequest()
        assert.deepEqual(spawn.mock.calls.at(-1).arguments.slice(0, 2), [command, flags])
        assert.equal(wizard.page, 2)
        wizard.next()
        assert.equal(wizard.page, 3)
        wizard.back()
        wizard.back()
        assert.equal(wizard.page, 1)
        assert.equal(back.mock.callCount(), 0)
        wizard.back()
        assert.equal(back.mock.callCount(), 1)
        wizard.cancel()
        assert.ok(abort.signal.aborted)
    }
    assert.equal(spawn.mock.callCount(), 6)
    assert.equal(run.mock.callCount(), 2)
    process.env.SSH_TTY = '/dev/pts/1'
    const remote = createCertificateArgs([], run)
    const manual = remote['team-id'].wizard(null, null)
    assert.equal(manual.openPortal, undefined)
    assert.equal(manual.portal, 'https://developer.apple.com/account/')
    const abort = new AbortController()
    const wizard = remote.cer.wizard(null, null, { 'team-id': team }, abort.signal)
    try {
        assert.equal(wizard.openPortal, undefined)
        assert.equal(wizard.showRequest, undefined)
        assert.equal(wizard.portal, CERTIFICATES_URL)
        wizard.next()
        await wizard.generate()
        assert.equal(wizard.showRequest, undefined)
        assert.equal(wizard.csr, csr)
    } finally {
        abort.abort()
    }
})

test('the CLI replaces the request and its key on every new creation', () => {
    const first = execute(command).data
    assert.match(first.csr, /\.certSigningRequest$/)
    assert.match(first.portal, /^https:\/\/developer\.apple\.com\//)
    const pem = readFileSync(first.csr, 'utf8')
    issue(first.csr)
    const second = execute(command).data
    assert.equal(second.csr, first.csr)
    assert.notEqual(readFileSync(second.csr, 'utf8'), pem)
    assert.throws(() => execute([...command, '--cer', cer]), /does not match/)
    issue(second.csr)
    execute([...command, '--cer', cer])
    assert.equal(existsSync(second.csr), false)
    assert.equal(existsSync(join(home, '.uno/developer-id/private', team)), false)
})

function startWizard(t, args, answers) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    t.after(cancel)
    return args.cer.wizard(cancel, cancel, answers, controller.signal)
}

test('a late result after cancellation releases its files without affecting another wizard', async (t) => {
    let dir
    let finish
    const delay = new Promise((resolve) => { finish = resolve })
    const account = createCertificateArgs([], async (args, env) => {
        const result = execute(args, env)
        dir = dirname(dirname(result.data.csr))
        await delay
        return result
    })
    const first = startWizard(t, account, { 'team-id': team })
    first.next()
    const preparing = first.generate()
    first.cancel()
    const another = startWizard(t, createCertificateArgs([], execute), { 'team-id': team })
    another.next()
    await another.generate()
    finish()
    await assert.rejects(preparing, { name: 'AbortError' })
    assert.equal(existsSync(dir), false)
    assert.ok(existsSync(another.csr))
    const folder = dirname(another.csr)
    const downloaded = join(folder, 'downloaded.cer')
    t.after(() => rmSync(dirname(folder), { recursive: true, force: true }))
    writeFileSync(downloaded, 'keep')
    another.cancel()
    assert.equal(readFileSync(downloaded, 'utf8'), 'keep')
    assert.equal(existsSync(another.csr), false)
    assert.equal(existsSync(join(dirname(folder), 'private')), false)
})

test('cancelling discards the request, while navigation and import retries keep the same key', async (t) => {
    const account = createCertificateArgs([], execute)
    assert.deepEqual(optionsOf(account.kind, {}).map((item) => item.value), ['developer-id'])
    const answers = { kind: 'developer-id' }
    assert.equal(walk(account, answers).next, 'team-id')
    assert.notEqual(check('team-id', account['team-id'], '../invalid', answers), true)
    const first = startWizard(t, account, { ...answers, 'team-id': team })
    assert.equal(first.csr, undefined)
    first.next()
    await first.generate()
    const original = readFileSync(first.csr, 'utf8')
    issue(first.csr)
    first.cancel()
    assert.equal(existsSync(dirname(dirname(first.csr))), false)
    assert.equal(existsSync(join(home, '.uno/developer-id')), false)

    const { args, buildTarget } = createBuildWorkflow(project, execute)
    if (process.platform !== 'win32')
        assert.deepEqual(optionsOf(args.signing, direct).map((item) => item.value), ['create', 'import'])
    const create = { ...direct, signing: 'create' }
    assert.equal(walk(args, create).next, 'team-id')
    const chosen = { ...create, 'team-id': team }
    assert.equal(walk(args, chosen).next, 'cer')
    const pending = startWizard(t, args, chosen)
    pending.next()
    await pending.generate()
    const pem = readFileSync(pending.csr, 'utf8')
    assert.notEqual(pem, original)
    assert.doesNotMatch(pem, /PRIVATE KEY/)
    const key = join(dirname(dirname(pending.csr)), 'private', team)
    if (process.platform !== 'win32') {
        assert.equal(statSync(key).mode & 0o777, 0o600)
        assert.equal(statSync(pending.csr).mode & 0o777, 0o600)
    }
    pending.back()
    pending.next()
    assert.equal(readFileSync(pending.csr, 'utf8'), pem)
    pending.next()
    assert.ok(args.cer.path)
    const finish = () => pending.confirm.run(cer)
    await assert.rejects(finish, /does not match/)
    writeFileSync(cer, 'broken')
    await assert.rejects(finish, /Could not read/)
    for (const fields of [{ owner: other }, { kind: 'Developer ID Installer' }, { oid: false }, { from: 1 }, { to: -1 }]) {
        issue(pending.csr, fields)
        await assert.rejects(finish, { code: 'invalid_credentials' })
    }
    const second = execute([...command.slice(0, -1), other]).data
    issue(second.csr)
    await assert.rejects(finish, /does not match/)
    assert.equal(savedCertificates('macos').length, 0)
    assert.equal(readFileSync(pending.csr, 'utf8'), pem)
    issue(pending.csr)
    // Refuse the store write, then retry with exactly the same CSR and certificate.
    writeFileSync(CREDENTIALS_DIR, 'blocked')
    await assert.rejects(finish)
    assert.ok(existsSync(key))
    assert.ok(existsSync(pending.csr))
    rmSync(CREDENTIALS_DIR)
    await finish()
    assert.equal(existsSync(key), false)
    assert.equal(existsSync(pending.csr), false)
    assert.ok(existsSync(second.csr))
    assert.equal(existsSync(dirname(dirname(pending.csr))), false)
    assert.equal(existsSync(process.env.FAKE_APPLE_LOG), false)
    assert.equal(savedCertificates('ios').length, 0)
    const [saved] = savedCertificates('macos')
    assert.equal(saved.team, team)
    assert.match(saved.password, /^[0-9a-f]{32}$/)
    assert.equal(readP12(readFileSync(saved.file), saved.password).sha1, saved.sha1)
    const completed = { ...chosen, cer }
    assert.equal(walk(args, completed).next, 'notarize')
    const target = buildTarget(walk(args, { ...completed, notarize: 'skip' }).all)
    assert.deepEqual(target.before, [])
    assert.ok(target.args.includes(saved.sha1))
    assert.ok(target.args.includes('managed'))
    assert.doesNotMatch(JSON.stringify(target), /notary|\.cer|password|team-id|portal|--keystore/)
    assert.equal(resolveBuild('--developer-id', saved.sha1).signing, 'managed')
    assert.equal(resolveBuild('--developer-id', saved.name, '--signing', 'keychain').signing, 'keychain')
    assert.throws(() => resolveBuild('--developer-id', saved.sha1, '--signing', 'unsigned'), { code: 'invalid_arg' })
    assert.throws(() => resolveBuild('--developer-id', saved.sha1, '--notary-profile', 'a', '--notary-issuer-id', randomUUID()), { code: 'invalid_arg' })
})

test('import a Developer ID .p12 during build, keep the password out of build and session arguments', async () => {
    const saved = provision()
    const base = ['credentials', 'macos', 'certificate']
    const exported = execute([...base, 'export', '--id', saved.id, '--dir', home]).data
    execute([...base, 'remove', '--id', saved.id])
    rmSync(exported.passwordFile)
    const { args, buildTarget } = createBuildWorkflow(project, (argv, env) => {
        assert.ok(!argv.includes(saved.password))
        assert.equal(env.UNO_CERTIFICATE_PASSWORD, saved.password)
        return execute(argv, env)
    })
    const answers = { ...direct, signing: 'import', p12: exported.file }
    assert.equal(walk(args, answers).next, 'password')
    assert.ok(args.password.secret)
    assert.notEqual(check('password', args.password, 'wrong', answers), true)
    answers.password = saved.password
    assert.equal(walk(args, answers).next, 'save-p12')
    await args['save-p12'].confirm.run('save', answers)
    const target = buildTarget(walk(args, { ...answers, 'save-p12': 'save', notarize: 'skip' }).all)
    assert.ok(target.args.includes(saved.sha1))
    assert.ok(!JSON.stringify(target).includes(saved.password))
    assert.ok(!JSON.stringify(target).includes(exported.file))
    assert.deepEqual(target.before, [])
})

test('same fingerprint in Keychain and uno stays in the source explicitly selected', { skip: process.platform === 'win32' }, () => {
    const saved = provision()
    const { args } = createBuildWorkflow(project, execute)
    const options = () => optionsOf(args.signing, direct).map((item) => item.value)
    fakeTool('security', 'exit 0')
    assert.deepEqual(options(), ['managed', 'create', 'import'])
    assert.throws(() => developerIdentity('keychain', saved.sha1), { code: 'missing_credentials' })
    fakeTool('security', `echo '1) ${saved.sha1} "${saved.name}"'`)
    assert.deepEqual(options(), ['managed', 'create', 'import', 'keychain'])
    assert.equal(developerIdentity('keychain', saved.sha1).id, undefined)
    assert.equal(developerIdentity('managed', saved.sha1).id, saved.id)
    assert.throws(() => developerIdentity('managed', saved.sha1, [{ ...saved, status: 'revoked' }]), { code: 'missing_credentials' })
    assert.throws(() => developerIdentity('managed', saved.sha1, []), { code: 'missing_credentials' })
})

test('the managed keychain verifies trust before signing and passes passwords only on stdin', { skip: process.platform === 'win32' }, async (t) => {
    const saved = provision()
    t.mock.method(globalThis, 'fetch', async () => new Response('fake intermediate'))
    const log = join(home, 'security.log')
    fakeTool('security', `
echo "$@" >> "${log}"
case "$1" in
    -i) read -r line; case "$line" in
        *import*) case "$line" in *"${saved.password}"*) ;; *) exit 1 ;; esac ;;
        esac ;;
    find-identity)
        if [ "$2" = "-v" ] && [ ! -f "${home}/trusted" ]; then exit 0; fi
        echo '1) ${saved.sha1} "${saved.name}"' ;;
esac`)
    const sign = t.mock.fn()
    await assert.rejects(withMacIdentity(saved.id, sign), { code: 'signing_failed' })
    assert.equal(sign.mock.callCount(), 0)
    writeFileSync(join(home, 'trusted'), '')
    await withMacIdentity(saved.id, sign)
    assert.equal(sign.mock.callCount(), 1)
    assert.equal(existsSync(sign.mock.calls[0].arguments[0]), false)
    // Match recordBuild's synchronous exit on cancellation, while the keychain is in use.
    const canceled = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { withMacIdentity } from './commands/build/macos/sign.mjs'
        import { recordBuild } from './lib/builds.js'
        await recordBuild(process.env.HOME, 'dist', 'macos', {}, () =>
            withMacIdentity('${saved.id}', (keychain) => {
                console.log(keychain)
                process.emit('SIGINT', 'SIGINT')
            }))
    `], { encoding: 'utf8', cwd: join(import.meta.dirname, '..'), env: { ...process.env, TMPDIR: home } })
    assert.equal(canceled.status, 130, canceled.stderr)
    assert.match(canceled.stdout, /uno-keychain-/)
    assert.ok(!existsSync(join(canceled.stdout.trim(), '..')))
    const calls = readFileSync(log, 'utf8')
    assert.ok(!calls.includes(saved.password))
    assert.doesNotMatch(calls, /create-keychain|unlock-keychain|set-key-partition-list/)
    assert.match(calls, /find-identity -v -p codesigning/)
    assert.match(calls, /delete-keychain/)
})

test('only an explicit choice of the signing team key submits the DMG and only Accepted staples it', { skip: process.platform === 'win32' }, async (t) => {
    provision()
    const output = fakeStdout()
    const previousOutput = setOutput(output)
    t.after(() => setOutput(previousOutput))
    const key = (team, keyId) => addCredential('api-key', { team, keyId, issuerId: randomUUID() },
        generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }))
    const wrong = await key(other, 'OTHERTM123')
    const right = await key(team, 'TEAMKEY123')
    const { args, buildTarget } = createBuildWorkflow(project, execute)
    const managed = { ...direct, signing: 'managed' }
    const { next, all } = walk(args, managed)
    assert.equal(next, 'notarize')
    assert.equal(args.notarize.default, 'skip')
    assert.deepEqual(optionsOf(args.notarize, all).map((item) => item.value), ['skip', right.issuerId, 'profile'])
    const flags = buildTarget(walk(args, { ...managed, notarize: right.issuerId }).all).args
    const resolved = resolveBuild(...flags.slice(3))
    assert.equal(resolved['notary-issuer-id'], right.issuerId)
    assert.ok(!flags.includes(right.file))
    await assert.rejects(notaryCredentials(team, { 'notary-issuer-id': wrong.issuerId }), { code: 'invalid_credentials' })
    await assert.rejects(notaryCredentials(team, { 'notary-issuer-id': randomUUID() }), { code: 'no_api_key' })
    const log = join(home, 'xcrun.log')
    const dmg = join(home, 'My Game.dmg')
    const id = randomUUID()
    const tool = (result, code = 0, staple = 0) => {
        rmSync(log, { force: true })
        fakeTool('xcrun', `
echo "$@" >> "${log}"
if [ "$1" = stapler ]; then exit ${staple}; fi
echo "${right.file}" >&2
echo '${result}'
exit ${code}`)
    }
    const accepted = JSON.stringify({ status: 'Accepted', id })
    tool(accepted)
    assert.equal(await notarize(dmg, await notaryCredentials(team, {})), false)
    assert.ok(!existsSync(log))
    const credentials = await notaryCredentials(team, resolved)
    assert.equal(await notarize(dmg, credentials), true)
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
        `notarytool submit ${dmg} --key ${right.file} --key-id ${right.keyId} --issuer ${right.issuerId} --wait --output-format json`,
        `stapler staple ${dmg}`,
    ])
    tool(accepted)
    assert.equal(await notarize(dmg, await notaryCredentials(team, { 'notary-profile': 'release' })), true)
    assert.match(readFileSync(log, 'utf8'), /--keychain-profile release --wait --output-format json/)
    for (const [result, code] of [['invalid JSON', 0], [accepted, 1], ['{}', 0], [JSON.stringify({ status: 'Invalid', id }), 0]]) {
        tool(result, code)
        await assert.rejects(notarize(dmg, credentials), (error) => {
            assert.equal(error.code, 'notarization_failed')
            assert.ok(!error.message.includes(right.file))
            assert.ok(!JSON.stringify(error.details).includes(right.file))
            if (result.includes('Invalid')) assert.ok(error.message.includes(id))
            return true
        })
        assert.doesNotMatch(readFileSync(log, 'utf8'), /stapler/)
    }
    tool(accepted, 0, 1)
    await assert.rejects(notarize(dmg, credentials), /stapler/)
    assert.ok(!output.output.includes(right.file))
})
