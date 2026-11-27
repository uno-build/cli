// The provisioning profiles of a project that uno keeps, one for each distribution: development, ad-hoc, app-store and
// enterprise. A profile names the app it is for, the certificates that may sign with it and, for development and ad
// hoc, the devices that may install the app. Kept in ~/.uno/credentials/projects/<id>/ios (see lib/credentials.js) as
// <distribution>.mobileprovision, a copy of the one imported, with what it says of it in <distribution>.json, so that
// nothing else has to read it: its name, its team, its app id, the SHA-1 of its certificates, its devices and when it
// expires.
//
// import takes a .mobileprovision the user has, and create has Apple make one, with the team key of App Store Connect
// that uno keeps for the team of the certificate it includes (see api-key.mjs): for the bundle id of the project, which
// it registers in the team when it is not there, and, for development and ad hoc, for every enabled device of the
// team. In Apple it is named uno <bundle id> <distribution>, and the one of that name made before is deleted, so that
// they do not pile up in the team.
//
// None is ever written over: a project that has one of that distribution fails with credentials_exist, and the one
// removed is gone.
import { existsSync, readdirSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import {
    DISTRIBUTIONS,
    IDENTITY_KINDS,
    api,
    createProfile as createAppleProfile,
    createToken,
    ensureBundleId,
    projectBundleId,
    registerDevices,
} from '../../../lib/apple.js'
import {
    IOS_DISTRIBUTIONS,
    PROJECTS_DIR,
    iosDir,
    savedApiKeys,
    savedCertificates,
    savedProfiles,
    writePrivate,
} from '../../../lib/credentials.js'
import { keyWithTeam } from './api-key.mjs'
import { appleCertificates } from './certificate.mjs'
import { CommandError, emit, fail } from '../../../lib/output.js'
import { readProjects } from '../../../lib/projects.js'
import { coversBundle, profileInfo } from '../../build/ios/sign.mjs'
import { homePath } from '../../build/native.mjs'

const LABELS = {
    development: 'development',
    'ad-hoc': 'ad hoc',
    'app-store': 'App Store',
    enterprise: 'enterprise',
}

// The certificate kept that a profile includes, by the SHA-1 of its certificates, as its SHA-1; null when there
// is none.
function keptCertificate(certificates) {
    return savedCertificates().find((certificate) => certificates.includes(certificate.sha1))?.sha1 ?? null
}

// A profile as list and import give it, with its id in Apple and its status there, and the certificate that signs
// with it: the SHA-1 of the one uno keeps, or null, and the id in Apple and the status there of the one uno keeps, or
// else of another it includes, as list last asked Apple (see listProfiles).
function describe(id, project, { file, ...info }) {
    return {
        id,
        ...(project.title ? { title: project.title } : {}),
        paths: project.paths,
        file,
        distribution: info.type,
        name: info.name,
        team: info.team,
        appId: info.appId,
        devices: info.devices.length,
        expires: info.expires,
        certificate: keptCertificate(info.certificates),
        certificateId: info.certificateId ?? keptInfo(info.certificates)?.certificateId ?? null,
        certificateStatus: info.certificateStatus ?? keptInfo(info.certificates)?.status ?? 'unknown',
        profileId: info.profileId ?? null,
        profileStatus: info.profileStatus ?? 'unknown',
    }
}

// The title of a project and the folders it is in, as projects.json knows them.
function knownProject(id) {
    const known = readProjects().filter((project) => project.id === id)
    return {
        title: known.find((project) => project.title)?.title,
        paths: known.map((project) => project.path),
    }
}

// Fails when the project has a profile of the distribution given: it has to be removed first.
function checkFree(id, title, distribution) {
    if (existsSync(path.join(iosDir(id), `${distribution}.mobileprovision`))) {
        fail(`The project ${title ?? id} has a ${LABELS[distribution]} provisioning profile already.`, {
            code: 'credentials_exist',
            hint: 'Remove it first with --action remove --profile-path, if it is to be replaced.',
        })
    }
}

// Fails out of macOS, whose tools read the profiles.
function checkMacOS() {
    if (process.platform !== 'darwin') {
        fail('Reading a provisioning profile requires macOS.', { code: 'unsupported' })
    }
}

// Has Apple create the provisioning profile of a distribution for a project, which includes the certificate kept at
// certificateFile, with the team key of its team, and keeps it. A profile for devices fails without any in the team.
export async function createProfile(id, title, distribution, certificateFile) {
    checkMacOS()
    checkFree(id, title, distribution)
    const project = knownProject(id)
    const bundle_id = project.paths.map((root) => projectBundleId(root)).find(Boolean)
    if (!bundle_id) {
        fail(`The bundle id of ${title ?? id} is not known: its Xcode project is not there.`, {
            code: 'no_bundle_id',
            hint: 'Run it in the folder of the project, which has platforms/ios.',
        })
    }
    const certificate = savedCertificates().find((saved) => saved.file === path.resolve(certificateFile))
    if (!certificate) {
        fail(`${certificateFile} is not a certificate that uno keeps.`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'certificate-path',
            hint: 'They are the ones --type certificate --action list gives.',
        })
    }
    const { profileType, identity, devices } = DISTRIBUTIONS[distribution]
    if (certificate.kind !== identity) {
        fail(`A ${LABELS[distribution]} profile takes an ${IDENTITY_KINDS[identity].name} certificate, not ${certificate.name}.`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'certificate-path',
        })
    }

    // The key of the team of the certificate, whose team may have to be found, for a key kept without it.
    let key
    for (const saved of savedApiKeys()) {
        const found = await keyWithTeam(saved).catch(() => saved)
        if (found.teamId === certificate.team) key = found
    }
    if (!key) {
        fail(`uno keeps no App Store Connect API key of the team ${certificate.team} of the certificate.`, {
            code: 'no_api_key',
            hint: 'Import the team key of that team with --type api-key --action import.',
        })
    }
    const token = createToken({ keyId: key.keyId, issuerId: key.issuerId, keyPath: key.file })

    const [apple_certificate] = await api(
        token,
        'GET',
        `/certificates?filter[serialNumber]=${encodeURIComponent(certificate.serialNumber)}&limit=1`,
    )
    if (!apple_certificate) {
        fail(`Apple no longer has the certificate ${certificate.name}: it was revoked.`, {
            code: 'certificate_revoked',
            hint: 'Remove it, and create or import another one.',
        })
    }
    const { resource: bundle } = await ensureBundleId(token, bundle_id, { appName: title })
    const device_ids = devices ? await registerDevices(token, []) : []
    if (devices && device_ids.length === 0) {
        fail(`The team has no devices, which a ${LABELS[distribution]} profile names.`, {
            code: 'no_devices',
            hint: 'Register them in https://developer.apple.com/account/resources/devices, or build for the App Store.',
        })
    }
    const profile = await createAppleProfile(token, {
        name: `uno ${bundle_id} ${distribution}`,
        profileType,
        bundleIdId: bundle.id,
        certificateId: apple_certificate.id,
        deviceIds: device_ids,
    })

    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-profile-'))
    try {
        const file = path.join(work_dir, `${distribution}.mobileprovision`)
        await writePrivate(file, Buffer.from(profile.attributes.profileContent, 'base64'))
        return await importProfile(id, title, file, { profileId: profile.id })
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}

// Imports a provisioning profile for a project: for its distribution, which it says, and for the app of the project,
// when its Xcode project says which; with a warning when uno keeps no certificate it includes, which a build needs.
// extra is kept with what it says of it, like the id in Apple of one created.
export async function importProfile(id, title, file, extra = {}) {
    checkMacOS()
    const source = path.resolve(file)
    const info = await profileInfo(source)
    if (info.expires < new Date()) {
        fail(`${file} expired on ${info.expires.toISOString().slice(0, 10)}.`, {
            code: 'invalid_credentials',
        })
    }
    const project = knownProject(id)
    const bundle_id = project.paths.map((root) => projectBundleId(root)).find(Boolean)
    if (bundle_id && !coversBundle(info.appId, bundle_id)) {
        fail(`${file} is for ${info.appId}, and the app of ${title ?? id} is ${bundle_id}.`, {
            code: 'invalid_credentials',
        })
    }
    const target = path.join(iosDir(id), `${info.type}.mobileprovision`)
    checkFree(id, title, info.type)
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await copyFile(source, target)
    await chmod(target, 0o600)
    const saved = {
        name: info.name,
        uuid: info.uuid,
        team: info.team,
        appId: info.appId,
        type: info.type,
        certificates: [...info.certificates],
        devices: info.devices,
        expires: info.expires.toISOString(),
        created: new Date().toISOString(),
        ...extra,
    }
    await writePrivate(target.replace(/\.mobileprovision$/, '.json'), `${JSON.stringify(saved, null, 4)}\n`)
    const result = describe(id, { ...project, title: title ?? project.title }, { file: target, ...saved })
    if (!result.certificate) {
        emit('warn', {
            text: `uno keeps no certificate that this profile includes, which its builds need.`,
            hint: 'Import its .p12 with uno credentials --platform ios --type certificate --action import --file.',
        })
    }
    return result
}

// The provisioning profiles in Apple of the teams whose key uno keeps, as { profiles: [{ id, uuid, state }], teams,
// failed }, like appleCertificates: state is ACTIVE, or INVALID when a certificate or the bundle id it is for is gone.
async function appleProfiles() {
    const profiles = []
    const teams = new Set()
    let failed = false
    for (const key of savedApiKeys()) {
        try {
            const token = createToken({ keyId: key.keyId, issuerId: key.issuerId, keyPath: key.file })
            const found = await api(token, 'GET', '/profiles?limit=200&fields[profiles]=uuid,profileState')
            for (const profile of found) {
                profiles.push({ id: profile.id, uuid: profile.attributes.uuid, state: profile.attributes.profileState })
            }
            const { teamId } = await keyWithTeam(key, { token })
            if (teamId) teams.add(teamId)
        } catch (error) {
            if (!(error instanceof CommandError)) throw error
            failed = true
        }
    }
    return { profiles, teams, failed }
}

// What uno keeps of the certificate kept that a profile includes, or undefined.
function keptInfo(certificates) {
    return savedCertificates().find((certificate) => certificates.includes(certificate.sha1))
}

// The provisioning profiles kept, of the ids given, or of every project, each with the certificate that signs with
// it as Apple has it: the one uno keeps, or else another one the profile includes, also when uno does not keep it, so
// that it is known which one to look for. Its status is active, revoked when Apple has the certificates of the team
// of the profile without any it includes, no_key without a key of that team, or unknown when a key could not ask.
// The profile itself is found in Apple by its UUID, for its id and its status: active, invalid, deleted when Apple has
// the profiles of its team without it, no_key or unknown. What Apple says is kept with each, when it changes, so that
// offline gives it without asking, as last asked.
export async function listProfiles(ids, { offline = false } = {}) {
    const all = ids ?? (existsSync(PROJECTS_DIR) ? readdirSync(PROJECTS_DIR) : [])
    const kept = all.flatMap((id) => savedProfiles(id).map((saved) => ({ id, saved })))
    const [apple, apple_profiles] =
        offline || kept.length === 0 ? [null, null] : await Promise.all([appleCertificates(), appleProfiles()])
    const profiles = []
    for (const { id, saved } of kept) {
        let info = saved
        if (apple) {
            const own = keptCertificate(saved.certificates)
            const included = apple.certificates.filter((certificate) => saved.certificates.includes(certificate.sha1))
            const found = included.find((certificate) => certificate.sha1 === own) ?? included[0]
            const status = found
                ? 'active'
                : apple.teams.has(saved.team)
                  ? 'revoked'
                  : apple.failed
                    ? 'unknown'
                    : 'no_key'
            const profile = apple_profiles.profiles.find((candidate) => candidate.uuid === saved.uuid)
            const profile_status = profile
                ? profile.state === 'ACTIVE'
                    ? 'active'
                    : 'invalid'
                : apple_profiles.teams.has(saved.team)
                  ? 'deleted'
                  : apple_profiles.failed
                    ? 'unknown'
                    : 'no_key'
            const { file, ...rest } = saved
            const learned = {
                ...rest,
                ...(found ? { certificateId: found.id } : {}),
                ...(status !== 'unknown' ? { certificateStatus: status } : {}),
                ...(profile ? { profileId: profile.id } : {}),
                ...(profile_status !== 'unknown' ? { profileStatus: profile_status } : {}),
            }
            const changed = ['certificateId', 'certificateStatus', 'profileId', 'profileStatus'].some(
                (field) => learned[field] !== rest[field],
            )
            if (changed) {
                await writePrivate(file.replace(/\.mobileprovision$/, '.json'), `${JSON.stringify(learned, null, 4)}\n`)
            }
            // Without an answer, as without a network, they are what Apple said last.
            info = {
                file,
                ...learned,
                certificateStatus: status === 'unknown' ? (rest.certificateStatus ?? status) : status,
                profileStatus: profile_status === 'unknown' ? (rest.profileStatus ?? profile_status) : profile_status,
            }
        }
        profiles.push(describe(id, knownProject(id), info))
    }
    return { profiles }
}

// Removes a provisioning profile for good, by the path uno keeps it at, and the folders of its project that are left
// empty.
export async function removeProfile(file) {
    const profile = path.resolve(file)
    const ios = path.dirname(profile)
    const kept =
        path.basename(ios) === 'ios' &&
        path.dirname(path.dirname(ios)) === PROJECTS_DIR &&
        IOS_DISTRIBUTIONS.some((distribution) => path.basename(profile) === `${distribution}.mobileprovision`)
    if (!kept) {
        fail(`${file} is not a provisioning profile that uno keeps.`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'profile-path',
            hint: `They are in ${homePath(PROJECTS_DIR)}/<id>/ios, which --action list gives.`,
        })
    }
    if (!existsSync(profile)) {
        fail(`uno keeps no provisioning profile ${homePath(profile)}.`, { code: 'not_found' })
    }
    await rm(profile, { force: true })
    await rm(profile.replace(/\.mobileprovision$/, '.json'), { force: true })
    await rmdir(ios).catch(() => {})
    await rmdir(path.dirname(ios)).catch(() => {})
    return { id: path.basename(path.dirname(ios)), removed: profile }
}
