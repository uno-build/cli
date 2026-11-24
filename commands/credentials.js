// Manages the credentials uno keeps in ~/.uno/credentials (see lib/credentials.js), which uno build signs with: it is
// the only command that writes there. A credential is of a platform and a type, and the action says what to do with
// it. "uno credentials --help" lists the options, generated from ARGS.
//
// Usage: uno credentials --platform android --type keystore --action create|import|list|remove
//                        [--file <keystore> [--alias <alias>]] [--id <project id>] [--all] [--config <file>]
//
// The keystore is the upload key of a project, which signs its release builds. create makes one, and import takes
// the one of a keystore the user has, whose password is UNO_KEYSTORE_PASSWORD, or its .password file, and the one of
// its key UNO_KEY_PASSWORD when it differs. Both are for the project of the folder, by the id of its uno.config.json,
// or the one of --id, and fail when it has one. list gives the one of the project, or with --all, or out of a
// project, those of every project. remove deletes the one of --id for good, which it always takes given.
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

    switch (args.action) {
        case 'create': {
            const { id, title } = project()
            return createKeystore(id, title)
        }
        case 'import': {
            const { id, title } = project()
            return importKeystore(id, title, args.file, args.alias)
        }
        case 'list': {
            if (args.all) return listKeystores()
            if (args.id) return listKeystores([args.id])
            // Out of a project, those of every project.
            const config_path = path.resolve(process.cwd(), args.config)
            if (!projectConfig(path.dirname(config_path))) return listKeystores()
            return listKeystores([folderProject(args.config).id])
        }
        case 'remove':
            return removeKeystore(args.id)
    }
}

run(main)
