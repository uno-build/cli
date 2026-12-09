// Signs a device build of build/ios/build.mjs, which Xcode builds unsigned, with the identity and the profile that
// credentials.mjs found or created: an identity of the keychain, or the one of a .p12 in a keychain of its own. Xcode
// would want the profile installed and the identity in the keychains of the user, which a CI machine does not have.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fail } from '../../../lib/args.js'
import forge from 'node-forge'
import { withP12Identity } from '../../../lib/apple.js'
import { exec as execIn, homePath } from './xcode.mjs'

const cwd = process.cwd()
// Tools run in the project root.
const exec = (command, args, options) => execIn(command, args, { cwd, ...options })

// The plist of a provisioning profile, the content of its CMS, read with node-forge: security cms would want a
// keychain, which a CI machine may not have. A file that is not a profile fails with invalid_credentials.
function profilePlist(profile_path) {
    try {
        const der = forge.util.createBuffer(readFileSync(profile_path).toString('binary'))
        const message = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der, { strict: false }))
        const content = message.rawCapture.content
        // An OCTET STRING, whole or in parts.
        const bytes = Array.isArray(content.value)
            ? content.value.map((part) => part.value).join('')
            : content.value
        const plist = Buffer.from(bytes, 'binary')
        if (!plist.includes('<plist')) throw new Error('no plist')
        return plist
    } catch {
        fail(`${homePath(profile_path)} is not a provisioning profile.`, { code: 'invalid_credentials' })
    }
}

// What a provisioning profile, a plist signed with CMS, says: { name, uuid, team, appId, type, expires,
// certificates, devices, entitlements }. appId is the bundle id it is for, or a wildcard like com.example.*,
// certificates the SHA-1 of the ones it was made with: only an identity of one of them can sign with it, and devices
// the UDIDs it lets install the app. type is development, ad-hoc, enterprise or app-store, the values of
// --distribution, and entitlements the plist of its entitlements. The profile has dates and data, which JSON cannot
// hold, so its keys are read one by one, with plutil of macOS.
export async function profileInfo(profile_path) {
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-profile-'))
    const plist = path.join(work_dir, 'profile.plist')
    try {
        await writeFile(plist, profilePlist(profile_path))
        const extract = (key, format) => exec('plutil', ['-extract', key, format, '-o', '-', plist])
        // A key the profile may not have.
        const optional = (key, format = 'raw') => extract(key, format).catch(() => undefined)
        const expiration = await extract('ExpirationDate', 'raw')
        const app_id = await extract('Entitlements.application-identifier', 'raw')
        // For an array, raw is the number of its items; each certificate is its DER in base64.
        const certificates = new Set()
        const count = Number(await extract('DeveloperCertificates', 'raw'))
        for (let index = 0; index < count; index++) {
            const der = Buffer.from(await extract(`DeveloperCertificates.${index}`, 'raw'), 'base64')
            certificates.add(createHash('sha1').update(der).digest('hex').toUpperCase())
        }
        // Only a development profile lets a debugger attach; ad hoc and development name the devices,
        // enterprise lets any device install, and App Store none.
        const type =
            (await optional('Entitlements.get-task-allow')) === 'true'
                ? 'app-development'
                : (await optional('ProvisionsAllDevices')) === 'true'
                  ? 'enterprise'
                  : (await optional('ProvisionedDevices')) !== undefined
                    ? 'ad-hoc'
                    : 'app-store'
        const team = app_id.split('.')[0]
        return {
            name: await extract('Name', 'raw'),
            uuid: await optional('UUID'),
            team,
            appId: app_id.slice(team.length + 1),
            type,
            expires: new Date(expiration),
            certificates,
            devices: JSON.parse((await optional('ProvisionedDevices', 'json')) ?? '[]'),
            entitlements: await extract('Entitlements', 'xml1'),
        }
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}

// Whether the app id of a profile, a bundle id or a wildcard like com.example.*, covers a bundle id.
export function coversBundle(app_id, bundle_id) {
    return app_id.endsWith('*') ? bundle_id.startsWith(app_id.slice(0, -1)) : app_id === bundle_id
}

// Reads a provisioning profile (see profileInfo) and checks that it can sign this app: not expired, and with an app
// id that is the bundle id or a wildcard that covers it. Writes the entitlements to sign with into the build
// directory, with the app id of this app in place of a wildcard. Returns { entitlements_path, certificates, devices,
// name, team, type, expires }. publish/ios/sign.mjs reads its profile with it too.
export async function readProfile(profile_path, bundle_id, build_dir) {
    const entitlements_path = path.join(build_dir, 'entitlements.plist')
    const { name, team, appId, type, expires, certificates, devices, entitlements } =
        await profileInfo(profile_path)
    await writeFile(entitlements_path, entitlements)

    const label = homePath(profile_path)
    if (expires < new Date()) {
        fail(`The provisioning profile ${label} expired on ${expires.toISOString().slice(0, 10)}.`, {
            code: 'signing_failed',
        })
    }
    if (!coversBundle(appId, bundle_id)) {
        fail(`The provisioning profile ${label} is for ${team}.${appId}, not for ${team}.${bundle_id}.`, {
            code: 'signing_failed',
        })
    }

    await exec('plutil', [
        '-replace',
        'application-identifier',
        '-string',
        `${team}.${bundle_id}`,
        entitlements_path,
    ])
    return {
        entitlements_path,
        certificates,
        devices,
        name,
        team,
        type,
        expires,
    }
}

// The SHA-1 of an identity of the keychains given as codesign takes it, by SHA-1 or by name.
export async function identityHash(identity) {
    if (/^[0-9A-F]{40}$/i.test(identity)) return identity.toUpperCase()
    const output = await exec('security', ['find-identity', '-v', '-p', 'codesigning'])
    const found = [...output.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"$/gm)].find(
        ([, , name]) => name === identity,
    )
    if (!found) {
        fail(`There is no signing identity ${identity} in the keychain.`, {
            code: 'signing_failed',
        })
    }
    return found[1]
}

// Fails when the profile was not made with the certificate of the identity: codesign would sign,
// but the device would not install the app.
export function checkProfileHas(profile, hash, identity) {
    if (profile.certificates.has(hash)) return
    fail(
        `The provisioning profile ${homePath(profile.path)} does not include the identity ${identity}.`,
        {
            code: 'signing_failed',
            hint: profile.saved
                ? 'Remove it, so that uno build makes it again with a key of App Store Connect, or pass a --profile that includes it.'
                : 'Pass a --profile that includes it.',
        },
    )
}

// Signs a device build, which Xcode builds unsigned: the framework and then the app, which seals
// the framework in, with the identity, the profile embedded and its entitlements. signer is
// { identity } for one of the keychain, or { p12, password } (see signerFor of credentials.mjs).
export async function signApp(app_path, signer, profile) {
    const framework_path = path.join(app_path, 'Frameworks/uno.framework')
    await cp(profile.path, path.join(app_path, 'embedded.mobileprovision'))
    const sign = async (identity, keychain) => {
        const args = [
            '-f',
            '-s',
            identity,
            ...(keychain ? ['--keychain', keychain] : []),
            '--timestamp=none',
        ]
        await exec('codesign', [...args, framework_path], { announce: true })
        await exec('codesign', [...args, '--entitlements', profile.entitlements_path, app_path], {
            announce: true,
        })
    }
    // An identity of the keychains of the user, or the one of a .p12 in a keychain of its own.
    if (signer.p12) {
        await withP12Identity(signer.p12, signer.password, ({ keychain, identity }) => {
            checkProfileHas(profile, identity, path.basename(signer.p12))
            return sign(identity, keychain)
        })
    } else {
        await sign(signer.identity)
    }
    await rm(profile.entitlements_path)
}
