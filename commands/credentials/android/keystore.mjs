// The upload key of a project, which signs its release builds of Android (see build/android/sign.mjs), kept in
// ~/.uno/credentials as an android.keystore of the project (see lib/credentials.js): made with keytool of the JDK, or
// imported from a keystore the user has, as PKCS12 with that one key, named upload, and with what it says of it in its
// record, so that nothing else has to open it: its password, the SHA-1 and SHA-256 fingerprints of its certificate,
// which Google Play, Firebase and Google Sign-In ask for, and when it expires. A keystore is of one project: one with
// several keys is not imported.
//
// None is ever written over: a project that has one fails with credentials_exist, and the one removed is gone.
// Passwords never go on a command line: keytool reads them from the environment.
import { X509Certificate, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import {
    addCredential,
    exportCredential,
    fileName,
    removeCredential,
    savedCredential,
    savedKeystores,
} from '../../../lib/credentials.js'
import { emit, fail } from '../../../lib/output.js'
import { readProjects } from '../../../lib/projects.js'
import { jdkTool } from '../../build/android/jdk.mjs'
import {
    PASSWORD_VAR,
    onlyKey,
    keystoreOpens,
    keystorePassword,
    runTool,
} from '../../build/android/sign.mjs'

// The name of the key of the keystore of a project, which only the tools that sign take.
const ALIAS = 'upload'

// The variable keytool reads the password of the key of an imported keystore from, when it is not the one of the
// keystore.
const KEY_PASSWORD_VAR = 'UNO_KEY_SECRET'

const EXISTS_HINT =
    'Remove it first with --action remove --id, if it is to be replaced: the builds signed with it can only be updated with it.'

function failIfExists(project, keystores = savedKeystores([project])) {
    if (keystores.some((saved) => saved.project === project)) {
        fail(`The project ${project} has a keystore already.`, { code: 'credentials_exist', hint: EXISTS_HINT })
    }
}

// A name for the subject of a certificate, with the characters that X.500 gives a meaning escaped.
function distinguishedName(title) {
    return `CN=${(title || 'uno').replace(/[,+"\\<>;=]/g, (char) => `\\${char}`)}`
}

// The fingerprints of the certificate of a key, and when it expires.
async function certificateOf(keystore, password) {
    const pem = await runTool(
        jdkTool('keytool'),
        [
            '-J-Duser.language=en',
            '-exportcert',
            '-rfc',
            '-keystore',
            keystore,
            '-alias',
            ALIAS,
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

// The projects uno knows of the id of a project: its title and the folders it is in, as projects.json knows them.
function knownProject(project) {
    const known = readProjects().filter((entry) => entry.id === project)
    return { title: known.find((entry) => entry.title)?.title, paths: known.map((entry) => entry.path) }
}

// A keystore as create, import and list give it: its record without its password, with the title of its project.
function describe({ password: _, file: __, ...record }, title, paths) {
    return { ...record, ...(title ? { title } : {}), paths }
}

// Runs make(keystore), which writes the keystore of a project at the path given, in a folder of its own, private, and
// keeps it: its file and its record. Returns the result of create and import.
async function keep(project, title, password, make) {
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-keystore-'))
    try {
        const keystore = path.join(work_dir, 'upload.jks')
        await make(keystore)
        const { sha1, sha256, expires } = await certificateOf(keystore, password)
        const record = await addCredential(
            'keystore',
            { project, sha1, sha256, password, expires },
            await readFile(keystore),
            (keystores) => failIfExists(project, keystores),
        )
        emit('warn', {
            text: `The keystore of ${title ?? project} is kept by uno in ~/.uno/credentials, with its password in ~/.uno/credentials.json.`,
            hint: 'Keep a copy of both: the builds signed with this key can only be updated with it.',
        })
        return describe(record, title, knownProject(project).paths)
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}

// Makes the upload key of a project: RSA of 2048 bits, valid for 10000 days, as Google Play asks, with a random
// password.
export async function createKeystore(project, title) {
    failIfExists(project)
    const password = randomBytes(18).toString('base64url')
    return keep(project, title, password, (keystore) =>
        runTool(
            jdkTool('keytool'),
            [
                '-J-Duser.language=en',
                '-genkeypair',
                '-keystore',
                keystore,
                '-storetype',
                'PKCS12',
                '-alias',
                ALIAS,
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
            {},
            { announce: true },
        ),
    )
}

// Imports the only key of a keystore the user has as the upload key of a project, into a PKCS12 keystore of its own, with
// the password of the keystore, which is UNO_KEYSTORE_PASSWORD, the .password file next to it, or the one uno keeps of
// it, for one it keeps. The password of the key is UNO_KEY_PASSWORD, when it is not that one. The certificate, and so
// the key Google Play knows, stays the same.
export async function importKeystore(project, title, file) {
    failIfExists(project)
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
    const alias = await onlyKey(source, password, 'file')
    return keep(project, title, password, async (keystore) => {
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
                    keystore,
                    '-deststoretype',
                    'PKCS12',
                    '-deststorepass:env',
                    PASSWORD_VAR,
                    '-destalias',
                    ALIAS,
                ],
                password,
                { [KEY_PASSWORD_VAR]: process.env.UNO_KEY_PASSWORD ?? password },
                { announce: true },
            )
        } catch (error) {
            fail(`The key of ${file} could not be imported.`, {
                code: 'invalid_credentials',
                hint: 'When the password of the key is not the one of the keystore, give it in UNO_KEY_PASSWORD.',
                ...(error.details?.output ? { output: error.details.output } : {}),
            })
        }
    })
}

// The upload keys kept, of the projects given, or of every one: each with its project as projects.json knows it, its
// title and the folders where it is. A project in more than one folder is likely copied, which a warning says.
export function listKeystores(projects) {
    const keystores = savedKeystores(projects).map((saved) => {
        const { title, paths } = knownProject(saved.project)
        if (paths.length > 1) {
            emit('warn', {
                text: `The project ${title ?? saved.project} is in ${paths.length} folders: ${paths.join(', ')}. They share its keystore.`,
                hint: 'A copy of a project needs an id of its own in its uno.config.json, to have credentials of its own.',
            })
        }
        return describe(saved, title, paths)
    })
    return { keystores }
}

// The keystore of an id, which fails when uno keeps none.
function kept(id) {
    return (
        savedCredential('keystore', id) ??
        fail(`uno keeps no keystore ${id}.`, {
            code: 'not_found',
            hint: 'uno credentials --platform android --type keystore --action list --all lists them.',
        })
    )
}

// Writes a copy of a keystore into dir, named by its project, as <project>.jks, with its password next to it in
// <project>.password, as import takes them back.
export async function exportKeystore(id, dir) {
    const saved = kept(id)
    const { title, paths } = knownProject(saved.project)
    const files = await exportCredential(saved, dir, `${fileName(title ?? saved.project)}.jks`)
    return { ...describe(saved, title, paths), ...files }
}

// Removes a keystore by its id.
export async function removeKeystore(id) {
    const removed = await removeCredential('keystore', id)
    if (!removed) {
        fail(`uno keeps no keystore ${id}.`, {
            code: 'not_found',
            hint: 'uno credentials --platform android --type keystore --action list --all lists them.',
        })
    }
    return { removed: describe(removed, knownProject(removed.project).title, knownProject(removed.project).paths) }
}
