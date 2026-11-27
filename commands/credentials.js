// Manages the credentials uno keeps in ~/.uno/credentials (see lib/credentials.js), which uno build signs with: it is
// the only command that writes there. A credential is of a platform and a type, and the action says what to do with
// it. "uno credentials --help" lists the options, generated from ARGS.
//
// Usage: uno credentials --platform android --type keystore --action create|import|list|remove
//                        [--file <keystore>] [--id <project id>] [--all] [--config <file>]
//        uno credentials --platform ios --type certificate --action create|import|list|remove
//                        [--kind development|distribution] [--issuer-id <id>] [--file <.p12>]
//                        [--certificate-path <kept .p12>]
//        uno credentials --platform ios --type profile --action create|import|list|remove
//                        [--distribution app-store|ad-hoc|development] [--certificate-path <kept .p12>]
//                        [--file <.mobileprovision>] [--profile-path <kept .mobileprovision>] [--id <project id>] [--all]
//        uno credentials --platform ios --type api-key --action import|list|remove
//                        [--file <AuthKey_XXXX.p8>] [--key-id <id>] [--issuer-id <id>] [--key-path <kept .p8>]
//
// The keystore is the upload key of a project, which signs its release builds. create makes one, and import takes
// the one of a keystore the user has, whose password is UNO_KEYSTORE_PASSWORD, or its .password file, and the one of
// its key UNO_KEY_PASSWORD when it differs. Both are for the project of the folder, by the id of its uno.config.json,
// or the one of --id, and fail when it has one. list gives the one of the project, or with --all, or out of a
// project, those of every project. remove deletes the one of --id for good, which it always takes given.
//
// A certificate of iOS is of the account, not of a project: create has Apple make one of --kind, with the API key
// kept for the team of --issuer-id, which it takes when uno keeps one only, import takes a .p12, whose password is
// UNO_CERTIFICATE_PASSWORD, or its .password file, list gives them all, with their id in Apple and whether Apple still
// has them, asked with the API keys kept, or with --offline as it was last asked, and remove deletes the one of
// --certificate-path, as list gives it, for good. A provisioning profile is of a project, like the keystore, one for
// each distribution: create has Apple make the one of --distribution, which includes the certificate of
// --certificate-path, the one there is of its kind by default, and import reads it from the file; both fail when the
// project has one, which has to be removed first; remove deletes the one of --profile-path, as list gives it.
//
// An App Store Connect API key is of the account too, a team key, one for each team: import takes a .p8 with its
// --key-id, which the name AuthKey_<key id>.p8 gives, and the --issuer-id of its team, once Apple takes them, and fails
// when the team has one, which has to be removed first; remove deletes the one of --key-path, as list gives it.
import path from 'node:path'
import process from 'node:process'
import { parseFlags, resolveArgs, run } from '../lib/args.js'
import { projectId } from '../lib/credentials.js'
import { projectConfig, readProjects, rememberProject } from '../lib/projects.js'
import { ARGS } from './credentials/args.mjs'
import {
    createKeystore,
    importKeystore,
    listKeystores,
    removeKeystore,
} from './credentials/android/keystore.mjs'
import {
    createCertificate,
    importCertificate,
    listCertificates,
    removeCertificate,
} from './credentials/ios/certificate.mjs'
import { createProfile, importProfile, listProfiles, removeProfile } from './credentials/ios/profile.mjs'
import { importApiKey, listApiKeys, removeApiKey } from './credentials/ios/api-key.mjs'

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

// The project of --id, with the title projects.json knows of it.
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
    const project = () => (args.id ? givenProject(args.id) : folderProject(args.config))

    // The ids whose credentials list gives: those of --id, of the project of the folder, or, with --all or out of a
    // project, undefined for every project.
    const listed = () => {
        if (args.all) return undefined
        if (args.id) return [args.id]
        const config_path = path.resolve(process.cwd(), args.config)
        if (!projectConfig(path.dirname(config_path))) return undefined
        return [folderProject(args.config).id]
    }

    if (args.type === 'certificate') {
        switch (args.action) {
            case 'create':
                return createCertificate(args.kind, args['issuer-id'])
            case 'import':
                return importCertificate(args.file)
            case 'list':
                return listCertificates({ offline: args.offline })
            case 'remove':
                return removeCertificate(args['certificate-path'])
        }
    }
    if (args.type === 'api-key') {
        switch (args.action) {
            case 'import':
                return importApiKey(args.file, args['key-id'], args['issuer-id'])
            case 'list':
                return listApiKeys()
            case 'remove':
                return removeApiKey(args['key-path'])
        }
    }
    if (args.type === 'profile') {
        switch (args.action) {
            case 'create': {
                const { id, title } = project()
                return createProfile(id, title, args.distribution, args['certificate-path'])
            }
            case 'import': {
                const { id, title } = project()
                return importProfile(id, title, args.file)
            }
            case 'list':
                return listProfiles(listed(), { offline: args.offline })
            case 'remove':
                return removeProfile(args['profile-path'])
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
        case 'remove':
            return removeKeystore(args.id)
    }
}

run(main)
