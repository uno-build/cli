// The identity and the provisioning profile that sign a device build of iOS which Xcode does not sign: found among the
// ones given and the ones uno keeps in ~/.uno/credentials/apple (see lib/apple.js), or created with a key of App Store
// Connect when they are missing or no longer fit, as EAS does with an account of Expo, but with no account: the key is
// the user's own, and nothing leaves the machine but the calls to Apple. build.mjs runs it before compiling, so that a
// missing credential fails, or is made, before the build.
//
// The signer is, by the flags of build.mjs:
//   --identity       an identity of the keychain;
//   --identity-p12   the one of a .p12, whose password is UNO_IDENTITY_PASSWORD or its .password file;
//   --managed        one uno keeps, of the kind the distribution takes (Apple Development for development, Apple
//                    Distribution for the rest), or a new one, made with the key and kept.
// The profile is --profile, or the one kept for the app and the distribution, or else a new one, made with the key and
// kept, when there is none, it expired, it is of another identity, or it lacks a connected iPhone or iPad that a
// development or ad hoc profile must name. Those devices are registered in the team first.
//
// The key is --asc-key, --asc-key-id and --asc-issuer-id, or UNO_ASC_KEY, UNO_ASC_KEY_ID and UNO_ASC_ISSUER_ID, or the
// one saved; it is saved once Apple takes it, so it is given once. It is needed only when something is made.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import process from 'node:process'
import { CommandError, emit, fail, step } from '../../../lib/output.js'
import {
    DISTRIBUTIONS,
    IDENTITIES_DIR,
    IDENTITY_KINDS,
    api,
    createToken,
    ensureBundleId,
    identityKind,
    p12Opens,
    p12Password,
    profilePath,
    saveAscKey,
    savedAscKey,
    writePrivate,
} from '../../../lib/apple.js'
import {
    createKeyAndRequest,
    createP12,
    readCertificate,
    readP12,
} from '../../publish/ios/identity.mjs'
import { connectedDevices } from '../../run/devices.mjs'
import { identityHash, readProfile } from './sign.mjs'
import { homePath } from './xcode.mjs'

const cwd = process.cwd()
const ASC_HINT =
    'Pass --asc-key <AuthKey_XXXX.p8> --asc-key-id <id> --asc-issuer-id <id>, or UNO_ASC_KEY, UNO_ASC_KEY_ID and UNO_ASC_ISSUER_ID. Create the key in App Store Connect → Users and Access → Integrations → App Store Connect API, with the Admin role; uno keeps it once Apple takes it.'
const LABELS = {
    development: 'development',
    'ad-hoc': 'ad hoc',
    'app-store': 'App Store',
    enterprise: 'enterprise',
}

// The kind of a certificate of the API, by its certificateType: DEVELOPMENT, IOS_DEVELOPMENT, DISTRIBUTION…
function certificateKind(type = '') {
    if (type.endsWith('DEVELOPMENT')) return 'development'
    if (type.endsWith('DISTRIBUTION')) return 'distribution'
    return undefined
}

// The key of App Store Connect of the flags, or of the environment, or the one saved; undefined without one.
function ascKey(options) {
    const keyPath = options['asc-key'] || process.env.UNO_ASC_KEY
    if (keyPath) {
        const keyId =
            options['asc-key-id'] ||
            process.env.UNO_ASC_KEY_ID ||
            /AuthKey_([A-Z0-9]+)\.p8$/i.exec(keyPath)?.[1]
        const issuerId = options['asc-issuer-id'] || process.env.UNO_ASC_ISSUER_ID
        if (!keyId || !issuerId) {
            fail('The key of App Store Connect needs its key id and its issuer id.', {
                code: 'missing_arg',
                exitCode: 2,
                hint: ASC_HINT,
            })
        }
        if (!existsSync(path.resolve(cwd, keyPath))) {
            fail(`App Store Connect key not found: ${keyPath}`, {
                code: 'invalid_arg',
                exitCode: 2,
            })
        }
        return { keyId, issuerId, keyPath: path.resolve(cwd, keyPath), given: true }
    }
    return savedAscKey()
}

// The calls to Apple of one build: a token, made the first time it is needed, from the key, which fails with what to
// do when there is none. why says what needs it.
function appleSession(options) {
    const key = ascKey(options)
    let token
    return {
        token(why) {
            if (!key) {
                fail(`${why} needs a key of App Store Connect, and there is none.`, {
                    code: 'needs_asc_key',
                    hint: ASC_HINT,
                })
            }
            token ??= createToken(key)
            return token
        },
        // Saves the key given once Apple took it.
        async keep() {
            if (token && key.given) await saveAscKey(key)
        },
    }
}

// The certificates of the team, each with the SHA-1 of its content, which is how the profiles and codesign name it.
async function teamCertificates(token) {
    const certificates = await api(token, 'GET', '/certificates?limit=200')
    return certificates.map((certificate) => ({
        ...certificate,
        sha1: createHash('sha1')
            .update(Buffer.from(certificate.attributes.certificateContent, 'base64'))
            .digest('hex')
            .toUpperCase(),
        kind: certificateKind(certificate.attributes.certificateType),
    }))
}

// The identities uno made and keeps in identities/, as { p12, password, sha1, name, team, expires, kind }, the valid
// ones only. A .p12 that does not open is left out.
function savedIdentities() {
    if (!existsSync(IDENTITIES_DIR)) return []
    return readdirSync(IDENTITIES_DIR)
        .filter((file) => file.endsWith('.p12'))
        .flatMap((file) => {
            const p12 = path.join(IDENTITIES_DIR, file)
            const password_path = p12.replace(/\.p12$/, '.password')
            if (!existsSync(password_path)) return []
            const password = readFileSync(password_path, 'utf8').trim()
            try {
                const read = readP12(readFileSync(p12), password)
                if (read.expires < new Date()) return []
                return [{ p12, password, ...read, kind: identityKind(read.name) }]
            } catch {
                return []
            }
        })
}

// Creates an identity of the kind given with the API: a certificate for a new key, in a .p12 with a random password
// next to it, in dir, as <SHA-1>.p12 and <SHA-1>.password. Apple allows few distribution certificates at once; when
// it refuses one, the error says so. If anything fails after the certificate is made, it is revoked. Returns
// { id, sha1, name, team, expires, p12, password }, p12 and password being the paths of the files.
export async function createIdentity(token, kind, dir) {
    const { keyPem, requestPem } = createKeyAndRequest()
    const created = await api(token, 'POST', '/certificates', {
        type: 'certificates',
        attributes: {
            certificateType: IDENTITY_KINDS[kind].certificateType,
            csrContent: requestPem,
        },
    })
    try {
        const der = Buffer.from(created.attributes.certificateContent, 'base64')
        const { sha1, name, team, certificate } = readCertificate(der)
        const password = randomBytes(16).toString('hex')
        const p12 = path.join(dir, `${sha1}.p12`)
        const password_path = path.join(dir, `${sha1}.password`)
        await writePrivate(p12, createP12(keyPem, certificate, password))
        await writePrivate(password_path, `${password}\n`)
        return {
            id: created.id,
            sha1,
            name,
            team,
            expires: created.attributes.expirationDate,
            p12,
            password: password_path,
        }
    } catch (error) {
        await api(token, 'DELETE', `/certificates/${created.id}`).catch((revoke_error) =>
            emit('warn', {
                text: `The certificate ${created.id} could not be revoked: ${revoke_error.message}`,
                hint: 'Revoke it in Certificates, Identifiers & Profiles.',
            }),
        )
        throw error
    }
}

// Registers in the team the iPhones and iPads given, { udid, name }, that it does not have, and returns the ids of
// every enabled iOS device of the team, which a development or ad hoc profile names.
export async function registerDevices(token, devices) {
    const registered = await api(token, 'GET', '/devices?filter[platform]=IOS&limit=200')
    const known = new Set(registered.map((device) => device.attributes.udid.toUpperCase()))
    const ids = registered
        .filter((device) => device.attributes.status === 'ENABLED')
        .map((device) => device.id)
    for (const device of devices) {
        if (known.has(device.udid.toUpperCase())) continue
        const created = await api(token, 'POST', '/devices', {
            type: 'devices',
            attributes: { name: device.name, udid: device.udid, platform: 'IOS' },
        })
        emit('info', { text: `Registered ${device.name} (${device.udid}) in the team` })
        ids.push(created.id)
    }
    return ids
}

// Creates a profile with the API, after deleting the ones of the same name, so that they do not pile up in the team.
// Returns its resource, whose profileContent is the profile in base64.
export async function createProfile(
    token,
    { name, profileType, bundleIdId, certificateId, deviceIds = [] },
) {
    for (const old of await api(
        token,
        'GET',
        `/profiles?filter[name]=${encodeURIComponent(name)}&limit=200`,
    )) {
        // The filter also matches names that only contain it.
        if (old.attributes.name === name) await api(token, 'DELETE', `/profiles/${old.id}`)
    }
    return api(token, 'POST', '/profiles', {
        type: 'profiles',
        attributes: { name, profileType },
        relationships: {
            bundleId: { data: { type: 'bundleIds', id: bundleIdId } },
            certificates: { data: [{ type: 'certificates', id: certificateId }] },
            ...(deviceIds.length > 0
                ? { devices: { data: deviceIds.map((id) => ({ type: 'devices', id })) } }
                : {}),
        },
    })
}

// The signer of the flags, as signApp takes it, with sha1, the SHA-1 of its certificate when it can be told, and
// kind, development or distribution. undefined for --managed, which is decided with the profile.
async function givenSigner(options) {
    if (options.identity) {
        const sha1 = await identityHash(options.identity)
        return {
            identity: options.identity,
            sha1,
            label: options.identity,
            kind: identityKind(options.identity),
        }
    }
    if (options['identity-p12']) {
        const p12 = path.resolve(cwd, options['identity-p12'])
        const password = p12Password(p12)
        const opens = p12Opens(p12, password)
        if (opens === false) {
            fail(`The password does not open ${options['identity-p12']}.`, {
                code: 'signing_failed',
                hint: 'Give it in UNO_IDENTITY_PASSWORD, or in a .password file next to the .p12.',
            })
        }
        // A .p12 encrypted with AES, which node-forge does not read, is only known once security imports it.
        const read = opens ? readP12(readFileSync(p12), password) : undefined
        return {
            p12,
            password,
            sha1: read?.sha1,
            label: path.basename(p12),
            kind: identityKind(read?.name),
        }
    }
    return undefined
}

// What is wrong with a profile for this build, or undefined when it fits: of the distribution, of the identity when it
// is known, and with the connected devices that it must name.
function misfit(profile, { distribution, sha1, devices }) {
    if (profile.type !== distribution)
        return `it is ${LABELS[profile.type]}, not ${LABELS[distribution]}`
    if (sha1 && !profile.certificates.has(sha1)) return 'it does not include the identity'
    if (DISTRIBUTIONS[distribution].devices) {
        const named = new Set(profile.devices.map((udid) => udid.toUpperCase()))
        const missing = devices.find((device) => !named.has(device.udid.toUpperCase()))
        if (missing) return `it does not include ${missing.name}`
    }
    return undefined
}

// Reads a profile, or undefined when it cannot sign this app: expired, or of another app.
async function readOrUndefined(profile_path, bundle_id, build_dir) {
    try {
        return await readProfile(profile_path, bundle_id, build_dir)
    } catch (error) {
        if (error instanceof CommandError) return undefined
        throw error
    }
}

// The signer and the profile of a device build signed by uno, as { signer, profile }: signer as signApp takes it, and
// profile as readProfile returns it, with its path and whether it is the one kept. bundle_id is the one of the
// project, and build_dir where readProfile writes the entitlements.
export async function signingFor(options, bundle_id, build_dir) {
    const distribution = options.distribution
    const apple = appleSession(options)
    const devices = DISTRIBUTIONS[distribution].devices ? connectedDevices() : []
    let signer = await givenSigner(options)
    if (signer?.kind && signer.kind !== DISTRIBUTIONS[distribution].identity) {
        fail(
            `${signer.label} is an ${IDENTITY_KINDS[signer.kind].name} identity, and a ${LABELS[distribution]} build needs an ${IDENTITY_KINDS[DISTRIBUTIONS[distribution].identity].name} one.`,
            { code: 'signing_failed' },
        )
    }

    // --profile: used as it is, checked.
    if (options.profile) {
        const profile_path = path.resolve(cwd, options.profile)
        const profile = await readProfile(profile_path, bundle_id, build_dir)
        const wrong = misfit(profile, { distribution, sha1: signer?.sha1, devices: [] })
        if (wrong) {
            fail(`The provisioning profile ${options.profile} does not fit: ${wrong}.`, {
                code: 'signing_failed',
            })
        }
        signer ??= managedFromProfile(profile, distribution)
        if (!signer) {
            fail(
                `uno keeps no identity that the provisioning profile ${options.profile} includes.`,
                {
                    code: 'signing_failed',
                    hint: 'Pass the identity with --identity or --identity-p12.',
                },
            )
        }
        return { signer, profile: { ...profile, path: profile_path, saved: false } }
    }

    // The profile kept for the app, when it fits.
    const saved_path = profilePath(bundle_id, distribution)
    const saved = existsSync(saved_path)
        ? await readOrUndefined(saved_path, bundle_id, build_dir)
        : undefined
    if (saved) {
        const saved_signer = signer ?? managedFromProfile(saved, distribution)
        const wrong = saved_signer
            ? misfit(saved, { distribution, sha1: saved_signer.sha1, devices })
            : 'uno keeps no identity it includes'
        if (!wrong)
            return { signer: saved_signer, profile: { ...saved, path: saved_path, saved: true } }
        // Only the devices are missing and there is no key to make it again: it still signs, for the devices it names.
        if (
            saved_signer &&
            !misfit(saved, { distribution, sha1: saved_signer.sha1, devices: [] }) &&
            !ascKey(options)
        ) {
            emit('warn', {
                text: `The provisioning profile ${homePath(saved_path)} does not fit: ${wrong}. The app installs only on the devices it names.`,
                hint: ASC_HINT,
            })
            return { signer: saved_signer, profile: { ...saved, path: saved_path, saved: true } }
        }
        emit('info', {
            text: `The provisioning profile ${homePath(saved_path)} does not fit: ${wrong}. uno makes it again.`,
        })
    }

    // Made with the key: the identity of --managed when there is none that fits, and the profile.
    const label = LABELS[distribution]
    const token = apple.token(`A ${label} provisioning profile for ${bundle_id}`)
    const certificates = await step('Reading the certificates of the team', () =>
        teamCertificates(token),
    )
    const kind = DISTRIBUTIONS[distribution].identity
    if (!signer) signer = await managedIdentity(token, certificates, kind)
    if (!signer.sha1) {
        fail(`The certificate of ${signer.label} cannot be read to make its profile.`, {
            code: 'signing_failed',
            hint: 'Pass a --profile made with it, or a .p12 encrypted with 3DES.',
        })
    }
    const certificate = certificates.find((certificate) => certificate.sha1 === signer.sha1)
    if (!certificate) {
        fail(
            `The certificate of ${signer.label} is not one of the team of the key of App Store Connect: it was revoked, it expired, or it is of another team.`,
            { code: 'signing_failed' },
        )
    }
    if (certificate.kind !== kind) {
        fail(
            `${signer.label} is an ${IDENTITY_KINDS[certificate.kind]?.name ?? 'unknown'} identity, and a ${label} build needs an ${IDENTITY_KINDS[kind].name} one.`,
            { code: 'signing_failed' },
        )
    }

    const profile = await step(
        `Making the ${label} provisioning profile of ${bundle_id}`,
        async () => {
            const { resource } = await ensureBundleId(token, bundle_id)
            const device_ids = DISTRIBUTIONS[distribution].devices
                ? await registerDevices(token, devices)
                : []
            if (DISTRIBUTIONS[distribution].devices && device_ids.length === 0) {
                fail(
                    `A ${label} profile names the devices it installs on, and the team has none.`,
                    {
                        code: 'signing_failed',
                        hint: 'Connect an iPhone or iPad, which uno build registers.',
                    },
                )
            }
            const created = await createProfile(token, {
                name: `uno ${bundle_id} ${distribution}`,
                profileType: DISTRIBUTIONS[distribution].profileType,
                bundleIdId: resource.id,
                certificateId: certificate.id,
                deviceIds: device_ids,
            })
            await writePrivate(saved_path, Buffer.from(created.attributes.profileContent, 'base64'))
            return readProfile(saved_path, bundle_id, build_dir)
        },
    )
    await apple.keep()
    return { signer, profile: { ...profile, path: saved_path, saved: true } }
}

// The identity uno keeps that a profile includes, of the kind the distribution takes, as a signer; undefined when
// there is none.
function managedFromProfile(profile, distribution) {
    const kind = DISTRIBUTIONS[distribution].identity
    const found = savedIdentities().find(
        (identity) => identity.kind === kind && profile.certificates.has(identity.sha1),
    )
    return found && managedSigner(found)
}

function managedSigner(identity) {
    return {
        p12: identity.p12,
        password: identity.password,
        sha1: identity.sha1,
        label: identity.name,
        kind: identity.kind,
    }
}

// The identity of --managed: one uno keeps of the kind given whose certificate the team still has, or else a new one.
async function managedIdentity(token, certificates, kind) {
    const team = new Set(
        certificates
            .filter((certificate) => certificate.kind === kind)
            .map((certificate) => certificate.sha1),
    )
    const kept = savedIdentities().find(
        (identity) => identity.kind === kind && team.has(identity.sha1),
    )
    if (kept) return managedSigner(kept)
    const created = await step(`Making an ${IDENTITY_KINDS[kind].name} certificate`, () =>
        createIdentity(token, kind, IDENTITIES_DIR),
    )
    emit('info', {
        text: `${created.name} is kept in ${homePath(created.p12)}, with its password next to it: copy both to sign on another machine.`,
    })
    // The new certificate is in the list from now on.
    certificates.push({
        id: created.id,
        sha1: created.sha1,
        kind,
        attributes: { certificateType: IDENTITY_KINDS[kind].certificateType },
    })
    return managedSigner({
        p12: created.p12,
        password: (await readFile(created.password, 'utf8')).trim(),
        sha1: created.sha1,
        name: created.name,
        kind,
    })
}
