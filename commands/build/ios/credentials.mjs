// The identity and the provisioning profile that sign a device build of iOS which Xcode does not sign: the ones given,
// or the ones uno keeps in ~/.uno/credentials (see lib/credentials.js), which uno credentials imports. It makes
// nothing: a missing or wrong one fails with missing_credentials or signing_failed, which says what to give. build.mjs
// runs it before compiling, so that it fails before the build.
//
// The signer is, by the flags of build.mjs:
//   --identity       an identity of the keychain;
//   --identity-p12   the one of a .p12, whose password is UNO_IDENTITY_PASSWORD or its .password file;
//   --managed        a certificate uno keeps in apple/certificates, of the kind the distribution takes (Apple
//                    Development for development, Apple Distribution for the rest): the one of --certificate-path,
//                    or else one that the profile includes.
// The profile is --profile, or else the one kept for the project and the distribution, in
// projects/<id>/ios/<distribution>.mobileprovision.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fail } from '../../../lib/output.js'
import { DISTRIBUTIONS, IDENTITY_KINDS, identityKind, p12Opens, p12Password } from '../../../lib/apple.js'
import { iosDir, savedCertificates } from '../../../lib/credentials.js'
import { readP12 } from '../../publish/ios/identity.mjs'
import { identityHash, readProfile } from './sign.mjs'
import { homePath } from './xcode.mjs'

const cwd = process.cwd()
const LABELS = {
    development: 'development',
    'ad-hoc': 'ad hoc',
    'app-store': 'App Store',
    enterprise: 'enterprise',
}

// The certificates uno keeps that have not expired, as { p12, password, sha1, name, kind }.
function savedIdentities() {
    return savedCertificates()
        .filter((certificate) => new Date(certificate.expires) > new Date())
        .map(({ file, password, sha1, name, kind }) => ({ p12: file, password, sha1, name, kind }))
}

// The signer of the flags, as signApp takes it, with sha1, the SHA-1 of its certificate when it can be told, and
// kind, development or distribution. undefined for --managed without --certificate-path, whose identity is the one
// the profile includes.
async function givenSigner(options) {
    if (options['certificate-path']) {
        const p12 = path.resolve(cwd, options['certificate-path'])
        const found = savedIdentities().find((identity) => identity.p12 === p12)
        if (!found) {
            fail(`uno keeps no valid certificate ${homePath(p12)}: it is not there, or it expired.`, {
                code: 'missing_credentials',
                hint: 'uno credentials --platform ios --type certificate --action list gives the ones it keeps.',
            })
        }
        return { p12, password: found.password, sha1: found.sha1, label: found.name, kind: found.kind }
    }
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

// What is wrong with a profile for this build, or undefined when it fits: of the distribution, and of the identity
// when it is known.
function misfit(profile, { distribution, sha1 }) {
    if (profile.type !== distribution)
        return `it is ${LABELS[profile.type]}, not ${LABELS[distribution]}`
    if (sha1 && !profile.certificates.has(sha1)) return 'it does not include the identity'
    return undefined
}

// The identity uno keeps that a profile includes, of the kind the distribution takes, as a signer; undefined when
// there is none.
function savedSigner(profile, distribution) {
    const kind = DISTRIBUTIONS[distribution].identity
    const found = savedIdentities().find(
        (identity) => identity.kind === kind && profile.certificates.has(identity.sha1),
    )
    return (
        found && {
            p12: found.p12,
            password: found.password,
            sha1: found.sha1,
            label: found.name,
            kind,
        }
    )
}

// The signer and the profile of a device build signed by uno, as { signer, profile }: signer as signApp takes it, and
// profile as readProfile returns it, with its path and whether it is the one kept. bundle_id is the one of the
// project, build_dir where readProfile writes the entitlements, and projectId a function that gives the id of the
// project, which the profile kept goes by, called only without --profile.
export async function signingFor(options, bundle_id, build_dir, projectId) {
    const distribution = options.distribution
    const label = LABELS[distribution]
    const kind = DISTRIBUTIONS[distribution].identity
    let signer = await givenSigner(options)
    if (signer?.kind && signer.kind !== kind) {
        fail(
            `${signer.label} is an ${IDENTITY_KINDS[signer.kind].name} identity, and a ${label} build needs an ${IDENTITY_KINDS[kind].name} one.`,
            { code: 'signing_failed' },
        )
    }

    const given = Boolean(options.profile)
    const profile_path = given
        ? path.resolve(cwd, options.profile)
        : path.join(iosDir(projectId()), `${distribution}.mobileprovision`)
    const name = given ? options.profile : homePath(profile_path)
    if (!given && !existsSync(profile_path)) {
        fail(`uno keeps no ${label} provisioning profile of this project.`, {
            code: 'missing_credentials',
            hint: 'Pass one with --profile, or import it with uno credentials --platform ios --type profile --action import --file.',
        })
    }
    const profile = await readProfile(profile_path, bundle_id, build_dir)
    const wrong = misfit(profile, { distribution, sha1: signer?.sha1 })
    if (wrong) {
        fail(`The provisioning profile ${name} does not fit: ${wrong}.`, {
            code: 'signing_failed',
        })
    }
    signer ??= savedSigner(profile, distribution)
    if (!signer) {
        fail(
            `uno keeps no ${IDENTITY_KINDS[kind].name} certificate that the provisioning profile ${name} includes.`,
            {
                code: 'missing_credentials',
                hint: 'Pass it with --identity or --identity-p12, or import its .p12 with uno credentials --platform ios --type certificate --action import --file.',
            },
        )
    }
    return { signer, profile: { ...profile, path: profile_path, saved: !given } }
}
