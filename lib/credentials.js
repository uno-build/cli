// Where uno keeps the credentials, in ~/.uno/credentials, which only the user can read. Those of a project go by the id
// of its uno.config.json, which uno create writes, so that its title and the ids of its apps can change:
//
//   projects/<id>/android/upload.jks    the upload key of the project, PKCS12, one key
//   projects/<id>/android/upload.json   { alias, password, sha1, sha256, expires, created }
//
// uno credentials writes them, and uno build reads them.
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fail } from './output.js'

export const CREDENTIALS_DIR = path.join(homedir(), '.uno/credentials')
export const PROJECTS_DIR = path.join(CREDENTIALS_DIR, 'projects')

// The folder of the Android credentials of a project.
export function androidDir(id) {
    return path.join(PROJECTS_DIR, path.basename(id), 'android')
}

// The upload key kept for a project, as { keystore, alias, password, sha1, sha256, expires, created }, or undefined
// when it has none.
export function savedKeystore(id) {
    const dir = androidDir(id)
    const keystore = path.join(dir, 'upload.jks')
    const info_path = path.join(dir, 'upload.json')
    if (!existsSync(keystore) || !existsSync(info_path)) return undefined
    return { keystore, ...JSON.parse(readFileSync(info_path, 'utf8')) }
}

// The id of the project of the uno.config.json given, which fails when it is not there or cannot be read, or has no id.
export function projectId(config_path) {
    let config
    try {
        config = JSON.parse(readFileSync(path.resolve(config_path), 'utf8'))
    } catch {}
    if (!config) {
        fail(`There is no project here: ${config_path} was not found.`, {
            code: 'no_project',
            hint: 'Run it in the folder of a project, or pass its uno.config.json with --config.',
        })
    }
    if (typeof config.id !== 'string' || !config.id) {
        fail(`The project has no id in ${config_path}, which its credentials are kept by.`, {
            code: 'no_project_id',
            hint: 'Projects made by uno create have one. Add "id" to uno.config.json, with a new UUID.',
        })
    }
    return config.id
}

// Writes a file only its owner can read, in folders only its owner can open: with a credential and its password, anyone
// signs as its owner.
export async function writePrivate(file, data) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, data, { mode: 0o600 })
    await chmod(file, 0o600)
}
