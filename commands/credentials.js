// Manages the credentials uno keeps in ~/.uno/credentials (see lib/credentials.js), which uno build signs with: it is
// the only command that writes there. A credential is of a platform and a type, and the action says what to do with
// it. "uno credentials --help" lists the options, generated from ARGS.
//
// Usage: uno credentials --platform android --type keystore --action create|import|list|export|remove
//                        [--file <keystore>] [--project <project id>] [--all] [--id <id>] [--dir <folder>]
//                        [--config <file>]
//        uno credentials --platform android --type service-account-key --action import|list|export|remove
//                        [--file <key>.json] [--id <id>] [--dir <folder>]
//        uno credentials --platform apple|ios|macos --type certificate --action create|ensure|import|list|export|remove
//                        [--kind development|distribution|mac-installer] [--issuer-id <id>] [--file <.p12>] [--id <id>]
//                        [--dir <folder>]
//        uno credentials --platform ios --type profile --action create|import|list|export|remove
//                        [--distribution app-store|ad-hoc|development] [--certificate <id>]
//                        [--file <.mobileprovision>] [--project <project id>] [--all] [--id <id>] [--dir <folder>]
//        uno credentials --platform apple|ios|macos --type api-key --action import|list|export|remove
//                        [--file <AuthKey_XXXX.p8>] [--key-id <id>] [--issuer-id <id>] [--id <id>] [--dir <folder>]
//
// Each credential kept has an id, which list gives, and export and remove take with --id. export writes a copy of it
// into the folder of --dir, named as it is known, with its password next to it in a .password file, for the ones that
// have one: what import takes back, as it is. It never writes over a file. remove deletes it.
//
// The keystore is the upload key of a project, which signs its release builds. create makes one, and import takes
// the one of a keystore the user has, whose password is UNO_KEYSTORE_PASSWORD, or its .password file, and the one of
// its key UNO_KEY_PASSWORD when it differs. Both are for the project of the folder, by the id of its uno.config.json,
// or the one of --project, and fail when it has one. list gives the one of the project, or with --all, or out of a
// project, those of every project.
//
// A Google service account key is of the account, not of a project: import takes the .json that Google Cloud lets
// download once, once Google takes it, and fails when its service account has one, which has to be removed first.
//
// iOS and macOS share Apple credentials. For the Mac App Store, ensure creates the missing app and installer
// identities for the selected team. The create action requests a certificate of --kind using the API key
// kept for the team of --issuer-id, which it takes when uno keeps one only, import takes a .p12, whose password is
// UNO_CERTIFICATE_PASSWORD, or its .password file, and list gives them all, with their id in Apple and whether Apple
// still has them, asked with the API keys kept. A provisioning profile is of a project, like the keystore, one for
// each distribution: create has Apple make the one of --distribution, which includes the certificate of --certificate,
// the one there is of its kind by default, and import reads it from the file; both fail when the project has one,
// which has to be removed first. list gives them with what Apple says of each.
//
// An App Store Connect API key is of the account too, a team key, one for each team: import takes a .p8 with its
// --key-id, which the name AuthKey_<key id>.p8 gives, and the --issuer-id of its team, once Apple takes them, and fails
// when the team has one, which has to be removed first.
import path from 'node:path'
import process from 'node:process'
import { parseFlags, resolveArgs, run } from '../lib/args.js'
import { projectId } from '../lib/credentials.js'
import { projectConfig, readProjects, rememberProject } from '../lib/projects.js'
import { ARGS } from './credentials/args.mjs'
import {
    createKeystore,
    exportKeystore,
    importKeystore,
    listKeystores,
    removeKeystore,
} from './credentials/android/keystore.mjs'
import {
    exportServiceAccountKey,
    importServiceAccountKey,
    listServiceAccountKeys,
    removeServiceAccountKey,
} from './credentials/android/service-account-key.mjs'
import {
    createCertificate,
    exportCertificate,
    importCertificate,
    listCertificates,
    removeCertificate,
} from './credentials/ios/certificate.mjs'
import { createProfile, exportProfile, importProfile, listProfiles, removeProfile } from './credentials/ios/profile.mjs'
import { exportApiKey, importApiKey, listApiKeys, removeApiKey } from './credentials/ios/api-key.mjs'
import { developerIdRequest } from './credentials/developer-id.mjs'
import { ensureStoreCertificates } from './credentials/macos.mjs'

// The questions live in credentials/args.mjs, which the TUI asks too.
export { ARGS }

// The project of the folder, as { id, title }, remembered in projects.json, so that the title of its id is known.
function folderProject(config) {
    const config_path = path.resolve(process.cwd(), config)
    const id = projectId(config_path)
    const dir = path.dirname(config_path)
    rememberProject(dir)
    return { id, title: projectConfig(dir)?.title }
}

// The project of --project, with the title projects.json knows of it.
function givenProject(id) {
    return { id, title: readProjects().find((project) => project.id === id)?.title }
}

async function main() {
    const args = resolveArgs(
        ARGS,
        parseFlags(ARGS, {
            description:
                'Manages the credentials uno keeps in ~/.uno/credentials, which uno build signs with.',
        }),
    )
    const project = () => (args.project ? givenProject(args.project) : folderProject(args.config))

    // The projects whose credentials list gives: the one of --project, the one of the folder, or, with --all or out of
    // a project, undefined for every project.
    const listed = () => {
        if (args.all) return undefined
        if (args.project) return [args.project]
        const config_path = path.resolve(process.cwd(), args.config)
        if (!projectConfig(path.dirname(config_path))) return undefined
        return [folderProject(args.config).id]
    }

    if (args.type === 'certificate') {
        switch (args.action) {
            case 'ensure':
                return ensureStoreCertificates(args['issuer-id'])
            case 'create':
                if (args.kind === 'developer-id') return developerIdRequest(args.team, args.cer)
                return createCertificate(args.kind, args['issuer-id'])
            case 'import':
                return importCertificate(args.file, args.platform, args.kind)
            case 'list':
                return listCertificates(args.platform)
            case 'export':
                return exportCertificate(args.id, args.dir, args.platform)
            case 'remove':
                return removeCertificate(args.id, args.platform)
        }
    }
    if (args.type === 'api-key') {
        switch (args.action) {
            case 'import':
                return importApiKey(args.file, args['key-id'], args['issuer-id'])
            case 'list':
                return listApiKeys()
            case 'export':
                return exportApiKey(args.id, args.dir)
            case 'remove':
                return removeApiKey(args.id)
        }
    }
    if (args.type === 'service-account-key') {
        switch (args.action) {
            case 'import':
                return importServiceAccountKey(args.file)
            case 'list':
                return listServiceAccountKeys()
            case 'export':
                return exportServiceAccountKey(args.id, args.dir)
            case 'remove':
                return removeServiceAccountKey(args.id)
        }
    }
    if (args.type === 'profile') {
        switch (args.action) {
            case 'create': {
                const { id, title } = project()
                return createProfile(id, title, args.distribution, args.certificate)
            }
            case 'import': {
                const { id, title } = project()
                return importProfile(id, title, args.file)
            }
            case 'list':
                return listProfiles(listed())
            case 'export':
                return exportProfile(args.id, args.dir)
            case 'remove':
                return removeProfile(args.id)
        }
    }
    switch (args.action) {
        case 'create': {
            const { id, title } = project()
            return createKeystore(id, title)
        }
        case 'import': {
            const { id, title } = project()
            return importKeystore(id, title, args.file)
        }
        case 'list':
            return listKeystores(listed())
        case 'export':
            return exportKeystore(args.id, args.dir)
        case 'remove':
            return removeKeystore(args.id)
    }
}

run(main)
