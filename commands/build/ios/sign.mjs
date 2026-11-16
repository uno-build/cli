// Signs a device build of build/ios/build.mjs, which Xcode builds unsigned, with --identity, an
// identity of the keychain, or --identity-p12, one of a .p12 in a keychain of its own, and
// --profile, or else the profile uno credentials made for the app. Xcode would want the profile
// installed and the identity in the keychains of the user, which a CI machine does not have.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fail } from '../../../lib/args.js'
import { p12Password, profilePath, withP12Identity } from '../../credentials/apple.mjs'
import { exec as execIn, homePath } from './xcode.mjs'

const cwd = process.cwd()
// Tools run in the project root.
const exec = (command, args) => execIn(command, args, { cwd })

// Reads a provisioning profile, a plist signed with CMS, and checks that it can sign this app:
// not expired, and with an app id that is the bundle id or a wildcard that covers it. Writes the
// entitlements to sign with into the build directory, with the app id of this app in place of a
// wildcard. Returns { entitlements_path, certificates, name, team, type }, certificates being the
// SHA-1 of the ones it was made with: only an identity of one of them can sign with it. type is
// development, ad-hoc, enterprise or app-store. The profile has dates and data, which JSON cannot
// hold, so its keys are read one by one. publish/ios/sign.mjs reads its profile with it too.
export async function readProfile(profile_path, bundle_id, build_dir) {
    const profile_plist_path = path.join(build_dir, 'profile.plist')
    const entitlements_path = path.join(build_dir, 'entitlements.plist')
    await exec('security', ['cms', '-D', '-i', profile_path, '-o', profile_plist_path])
    const extract = (key, format) =>
        exec('plutil', ['-extract', key, format, '-o', '-', profile_plist_path])
    // A key the profile may not have.
    const optional = (key) => extract(key, 'raw').catch(() => undefined)
    const expiration = await extract('ExpirationDate', 'raw')
    const app_id = await extract('Entitlements.application-identifier', 'raw')
    await writeFile(entitlements_path, await extract('Entitlements', 'xml1'))
    // For an array, raw is the number of its items; each certificate is its DER in base64.
    const certificates = new Set()
    const count = Number(await extract('DeveloperCertificates', 'raw'))
    for (let index = 0; index < count; index++) {
        const der = Buffer.from(await extract(`DeveloperCertificates.${index}`, 'raw'), 'base64')
        certificates.add(createHash('sha1').update(der).digest('hex').toUpperCase())
    }
    const name = await extract('Name', 'raw')
    // Only a development profile lets a debugger attach; ad hoc and development name the devices,
    // enterprise lets any device install, and App Store none.
    const type =
        (await optional('Entitlements.get-task-allow')) === 'true'
            ? 'development'
            : (await optional('ProvisionsAllDevices')) === 'true'
              ? 'enterprise'
              : (await optional('ProvisionedDevices')) !== undefined
                ? 'ad-hoc'
                : 'app-store'
    await rm(profile_plist_path)

    const label = homePath(profile_path)
    if (new Date(expiration) < new Date()) {
        fail(`The provisioning profile ${label} expired on ${expiration}.`, {
            code: 'signing_failed',
        })
    }
    const team = app_id.split('.')[0]
    const pattern = app_id.slice(team.length + 1)
    const covers = pattern.endsWith('*')
        ? bundle_id.startsWith(pattern.slice(0, -1))
        : pattern === bundle_id
    if (!covers) {
        fail(`The provisioning profile ${label} is for ${app_id}, not for ${team}.${bundle_id}.`, {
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
    return { entitlements_path, certificates, name, team, type }
}

// The SHA-1 of an identity of the keychains given as codesign takes it, by SHA-1 or by name.
async function identityHash(identity) {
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
function checkProfileHas(profile, hash, identity) {
    if (profile.certificates.has(hash)) return
    const fix = profile.saved
        ? 'Create it again with: uno credentials ios --action profile'
        : 'Pass a --profile that includes it, or leave --profile out to use the one of uno credentials.'
    fail(
        `The provisioning profile ${homePath(profile.path)} does not include the identity ${identity}.`,
        { code: 'signing_failed', hint: fix },
    )
}

// Signs a device build, which Xcode builds unsigned: the framework and then the app, which seals
// the framework in, with the identity, the profile embedded and its entitlements.
export async function signApp(app_path, options, profile) {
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
        await exec('codesign', [...args, framework_path])
        await exec('codesign', [...args, '--entitlements', profile.entitlements_path, app_path])
    }
    // An identity of the keychains of the user, or the one of a .p12 in a keychain of its own.
    if (options['identity-p12']) {
        const p12_path = path.resolve(cwd, options['identity-p12'])
        await withP12Identity(p12_path, p12Password(p12_path), ({ keychain, identity }) => {
            checkProfileHas(profile, identity, path.basename(p12_path))
            return sign(identity, keychain)
        })
    } else {
        await sign(options.identity)
    }
    await rm(profile.entitlements_path)
}

// The profile of a device build: --profile, or else the one uno credentials saved for the app.
// Returns readProfile's result, with its path and whether it is the saved one.
async function deviceProfile(options, bundle_id, build_dir) {
    const saved = !options.profile
    const profile_path = saved ? profilePath(bundle_id) : path.resolve(cwd, options.profile)
    if (!existsSync(profile_path)) {
        fail(`There is no provisioning profile for ${bundle_id}.`, {
            code: 'signing_failed',
            hint: 'Create it with: uno credentials ios --action profile',
        })
    }
    return { ...(await readProfile(profile_path, bundle_id, build_dir)), path: profile_path, saved }
}

// Reads the profile to sign with and checks it before the build, so that a wrong one fails
// right away: --profile, or else the one uno credentials made for the app. It checks too that the
// identity of the keychain is in it; the identity of a .p12 is only known once it is in its
// keychain, so signApp checks it. Returns the profile, which signApp takes.
export async function signingProfile(options, bundle_id, build_dir) {
    const profile = await deviceProfile(options, bundle_id, build_dir)
    if (options.identity) {
        checkProfileHas(profile, await identityHash(options.identity), options.identity)
    }
    return profile
}

// What signs, for the step: the .p12 or the identity given.
export function signerName(options) {
    return options['identity-p12'] ? path.basename(options['identity-p12']) : options.identity
}
