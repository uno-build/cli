// The provisioning profiles of a project that uno keeps, one for each distribution: development, ad-hoc, app-store and
// enterprise. A profile names the app it is for, the certificates that may sign with it and, for development and ad
// hoc, the devices that may install the app. Kept in ~/.uno/credentials/projects/<id>/ios (see lib/credentials.js) as
// <distribution>.mobileprovision, a copy of the one imported, with what it says of it in <distribution>.json, so that
// nothing else has to read it: its name, its team, its app id, the SHA-1 of its certificates, its devices and when it
// expires.
//
// None is ever written over: a project that has one of that distribution fails with credentials_exist, and the one
// removed is gone.
import { existsSync, readdirSync } from 'node:fs'
import { chmod, copyFile, mkdir, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { projectBundleId } from '../../../lib/apple.js'
import {
    IOS_DISTRIBUTIONS,
    PROJECTS_DIR,
    iosDir,
    savedCertificates,
    savedProfiles,
    writePrivate,
} from '../../../lib/credentials.js'
import { emit, fail } from '../../../lib/output.js'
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

// A profile as list and import give it.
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

// Imports a provisioning profile for a project: for its distribution, which it says, and for the app of the project,
// when its Xcode project says which; with a warning when uno keeps no certificate it includes, which a build needs.
export async function importProfile(id, title, file) {
    if (process.platform !== 'darwin') {
        fail('Reading a provisioning profile requires macOS.', { code: 'unsupported' })
    }
    const source = path.resolve(file)
    const info = await profileInfo(source)
    const label = LABELS[info.type]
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
    if (existsSync(target)) {
        fail(`The project ${title ?? id} has a ${label} provisioning profile already.`, {
            code: 'credentials_exist',
            hint: 'Remove it first with --action remove --profile-path, if it is to be replaced.',
        })
    }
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

// The provisioning profiles kept, of the ids given, or of every project.
export function listProfiles(ids) {
    const all = ids ?? (existsSync(PROJECTS_DIR) ? readdirSync(PROJECTS_DIR) : [])
    return {
        profiles: all.flatMap((id) => {
            const project = knownProject(id)
            return savedProfiles(id).map((saved) => describe(id, project, saved))
        }),
    }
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
