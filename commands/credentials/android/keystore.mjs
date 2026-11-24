// The upload key of a project, which signs its release builds of Android (see build/android/sign.mjs), kept in
// ~/.uno/credentials/projects/<id>/android (see lib/credentials.js): made with keytool of the JDK, or imported from a
// keystore the user has, as PKCS12 with that one key, and with what it says of it in upload.json, so that nothing else
// has to open it: its alias, its password, the SHA-1 and SHA-256 fingerprints of its certificate, which Google Play,
// Firebase and Google Sign-In ask for, and when it expires.
//
// None is ever written over: a project that has one fails with credentials_exist, and the one removed is gone.
// Passwords never go on a command line: keytool reads them from the environment.
import { X509Certificate, randomBytes } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { chmod, mkdir, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { PROJECTS_DIR, androidDir, savedKeystore, writePrivate } from '../../../lib/credentials.js'
import { emit, fail } from '../../../lib/output.js'
import { readProjects } from '../../../lib/projects.js'
import {
    PASSWORD_VAR,
    jdkTool,
    keystoreAliases,
    keystoreOpens,
    keystorePassword,
    runTool,
} from '../../build/android/sign.mjs'
import { homePath } from '../../build/native.mjs'

// The variable keytool reads the password of the key of an imported keystore from, when it is not the one of the
// keystore.
const KEY_PASSWORD_VAR = 'UNO_KEY_SECRET'

// The files of the upload key of a project.
function files(id) {
    const dir = androidDir(id)
    return { dir, keystore: path.join(dir, 'upload.jks'), info: path.join(dir, 'upload.json') }
}

function failIfExists(id) {
    if (existsSync(files(id).keystore)) {
        fail(`The project ${id} has an upload key already.`, {
            code: 'credentials_exist',
            hint: 'Remove it first with --action remove --id, if it is to be replaced: the builds signed with it can only be updated with it.',
        })
    }
}

// A name for the subject of a certificate, with the characters that X.500 gives a meaning escaped.
function distinguishedName(title) {
    return `CN=${(title || 'uno').replace(/[,+"\\<>;=]/g, (char) => `\\${char}`)}`
}

// The fingerprints of the certificate of a key, and when it expires.
async function certificateOf(keystore, alias, password) {
    const pem = await runTool(
        jdkTool('keytool'),
        [
            '-J-Duser.language=en',
            '-exportcert',
            '-rfc',
            '-keystore',
            keystore,
            '-alias',
            alias,
            '-storepass:env',
            PASSWORD_VAR,
        ],
        password,
    )
    const certificate = new X509Certificate(pem)
    return {
        sha1: certificate.fingerprint,
        sha256: certificate.fingerprint256,
        expires: new Date(certificate.validTo).toISOString(),
    }
}

// Writes upload.json next to the keystore, private like it, and returns the result of create and import.
async function save(id, title, { keystore, info }, alias, password) {
    await chmod(keystore, 0o600)
    const certificate = await certificateOf(keystore, alias, password)
    const created = new Date().toISOString()
    await writePrivate(
        info,
        `${JSON.stringify({ alias, password, ...certificate, created }, null, 4)}\n`,
    )
    emit('warn', {
        text: `The upload key of ${title ?? id} is in ${homePath(keystore)}, with its password in ${path.basename(info)}.`,
        hint: 'Keep a copy of both: the builds signed with this key can only be updated with it.',
    })
    return { id, ...(title ? { title } : {}), file: keystore, alias, ...certificate }
}

// Makes the upload key of a project: RSA of 2048 bits, valid for 10000 days, as Google Play asks, with a random
// password.
export async function createKeystore(id, title) {
    failIfExists(id)
    const project = files(id)
    const password = randomBytes(18).toString('base64url')
    await mkdir(project.dir, { recursive: true, mode: 0o700 })
    await runTool(
        jdkTool('keytool'),
        [
            '-J-Duser.language=en',
            '-genkeypair',
            '-keystore',
            project.keystore,
            '-storetype',
            'PKCS12',
            '-alias',
            'upload',
            '-keyalg',
            'RSA',
            '-keysize',
            '2048',
            '-validity',
            '10000',
            '-dname',
            distinguishedName(title),
            '-storepass:env',
            PASSWORD_VAR,
            '-keypass:env',
            PASSWORD_VAR,
        ],
        password,
    )
    return save(id, title, project, 'upload', password)
}

// Imports the key of a keystore the user has as the upload key of a project, into a PKCS12 keystore of its own, with
// the password of the keystore, which is UNO_KEYSTORE_PASSWORD or the .password file next to it. The password of the
// key is UNO_KEY_PASSWORD, when it is not that one. The certificate, and so the key Google Play knows, stays the same.
export async function importKeystore(id, title, file, alias_given) {
    failIfExists(id)
    const source = path.resolve(file)
    const password = keystorePassword(source)
    if (password === undefined) {
        fail(`There is no password for the keystore ${file}.`, {
            code: 'invalid_credentials',
            hint: 'Give it in UNO_KEYSTORE_PASSWORD, or in a .password file next to the keystore.',
        })
    }
    if (keystoreOpens(source, password) === false) {
        fail(`The password does not open the keystore ${file}.`, {
            code: 'invalid_credentials',
            hint: 'Give it in UNO_KEYSTORE_PASSWORD, or in a .password file next to the keystore.',
        })
    }
    const aliases = await keystoreAliases(source, password)
    const alias = alias_given || (aliases.length === 1 ? aliases[0] : undefined)
    if (!alias || !aliases.includes(alias)) {
        fail(
            alias
                ? `The keystore ${file} has no key ${alias}.`
                : `The keystore ${file} has ${aliases.length} keys: say which with --alias.`,
            {
                code: 'invalid_arg',
                exitCode: 2,
                arg: 'alias',
                options: aliases.map((value) => ({ value })),
            },
        )
    }
    const project = files(id)
    await mkdir(project.dir, { recursive: true, mode: 0o700 })
    try {
        await runTool(
            jdkTool('keytool'),
            [
                '-J-Duser.language=en',
                '-importkeystore',
                '-noprompt',
                '-srckeystore',
                source,
                '-srcstorepass:env',
                PASSWORD_VAR,
                '-srcalias',
                alias,
                '-srckeypass:env',
                KEY_PASSWORD_VAR,
                '-destkeystore',
                project.keystore,
                '-deststoretype',
                'PKCS12',
                '-deststorepass:env',
                PASSWORD_VAR,
                '-destalias',
                alias,
            ],
            password,
            { [KEY_PASSWORD_VAR]: process.env.UNO_KEY_PASSWORD ?? password },
        )
    } catch (error) {
        await rm(project.keystore, { force: true })
        fail(`The key ${alias} of ${file} could not be imported.`, {
            code: 'invalid_credentials',
            hint: 'When the password of the key is not the one of the keystore, give it in UNO_KEY_PASSWORD.',
            ...(error.details?.output ? { output: error.details.output } : {}),
        })
    }
    return save(id, title, project, alias, password)
}

// The upload keys kept, of the ids given, or of every project: each with its project as projects.json knows it, its
// title and the folders where it is. A project in more than one folder is likely copied, which a warning says.
export function listKeystores(ids) {
    const all = ids ?? (existsSync(PROJECTS_DIR) ? readdirSync(PROJECTS_DIR) : [])
    const projects = readProjects()
    const keystores = all.flatMap((id) => {
        const saved = savedKeystore(id)
        if (!saved) return []
        const known = projects.filter((project) => project.id === id)
        const title = known.find((project) => project.title)?.title
        const paths = known.map((project) => project.path)
        if (paths.length > 1) {
            emit('warn', {
                text: `The project ${title ?? id} is in ${paths.length} folders: ${paths.join(', ')}. They share its upload key.`,
                hint: 'A copy of a project needs an id of its own in its uno.config.json, to have credentials of its own.',
            })
        }
        return [
            {
                id,
                ...(title ? { title } : {}),
                paths,
                file: saved.keystore,
                alias: saved.alias,
                sha1: saved.sha1,
                sha256: saved.sha256,
                expires: saved.expires,
            },
        ]
    })
    return { keystores }
}

// Removes the upload key of a project for good, and the folder of the project when nothing else is left in it.
export async function removeKeystore(id) {
    const { dir } = files(id)
    if (!existsSync(dir)) {
        fail(`The project ${id} has no upload key.`, {
            code: 'not_found',
            hint: 'uno credentials --platform android --type keystore --action list --all lists them.',
        })
    }
    await rm(dir, { recursive: true, force: true })
    await rmdir(path.dirname(dir)).catch(() => {})
    return { id, removed: dir }
}
