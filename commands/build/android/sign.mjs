// Signs a release build of Android, which Gradle makes unsigned: an APK with apksigner of the build-tools of the SDK,
// after zipalign, and an AAB with jarsigner of the JDK, as Google Play takes it. Signing after Gradle, instead of with a
// signingConfig of build.gradle, works on every project, also the ones made before.
//
// The key is of a keystore: --keystore, with --keystore-alias or its only alias, and its password in
// UNO_KEYSTORE_PASSWORD or in a .password file next to it; or else the upload key uno keeps for the app in
// ~/.uno/credentials/android/<application id>/upload.jks, which it generates with keytool the first time, as EAS does.
// Google Play takes the updates of an app only signed with the same upload key, so the warning of its generation says
// to keep a copy. The password never goes on a command line: the tools read it from the environment.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { writePrivate } from '../../../lib/apple.js'
import { CommandError, emit, fail } from '../../../lib/output.js'
import { homePath } from '../native.mjs'

const ANDROID_DIR = path.join(homedir(), '.uno/credentials/android')
// The variable the tools read the password from.
const PASSWORD_VAR = 'UNO_KEYSTORE_SECRET'

// Runs a tool with the password of the key in its environment, and resolves with its stdout. A failure fails with what
// it said, without the password.
function run(command, args, password) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            env: { ...process.env, [PASSWORD_VAR]: password ?? '' },
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) =>
            reject(
                new CommandError(`Failed to run ${command}: ${error.message}`, {
                    code: 'not_installed',
                }),
            ),
        )
        child.on('close', (code) => {
            if (code === 0) return resolve(stdout.trim())
            let output = (stderr.trim() || stdout.trim()).trim()
            if (password) output = output.replaceAll(password, '…')
            reject(
                new CommandError(`${path.basename(command)} failed with exit code ${code}.`, {
                    code: 'signing_failed',
                    ...(output ? { output } : {}),
                }),
            )
        })
    })
}

// A tool of the JDK: the one of JAVA_HOME, as Gradle takes, or else the one of the PATH.
function jdkTool(name) {
    return process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name) : name
}

// The newest build-tools of the SDK that has apksigner, whose zipalign goes with it.
export function buildTools(sdk) {
    const dir = path.join(sdk, 'build-tools')
    const versions = existsSync(dir)
        ? readdirSync(dir).filter((version) => existsSync(path.join(dir, version, 'apksigner')))
        : []
    const compare = (a, b) => {
        const [x, y] = [a, b].map((version) =>
            version.split(/[.-]/).map((part) => Number(part) || 0),
        )
        for (let index = 0; index < Math.max(x.length, y.length); index++) {
            if ((x[index] ?? 0) !== (y[index] ?? 0)) return (x[index] ?? 0) - (y[index] ?? 0)
        }
        return 0
    }
    const newest = versions.sort(compare).at(-1)
    if (!newest) {
        fail('There are no build-tools in the Android SDK, whose apksigner signs the APK.', {
            code: 'not_installed',
            hint: 'Install them with the sdkmanager of the SDK: sdkmanager "build-tools;36.0.0".',
        })
    }
    return path.join(dir, newest)
}

// The password of a keystore: UNO_KEYSTORE_PASSWORD, or else the .password file next to it; undefined when neither.
export function keystorePassword(keystore) {
    if (process.env.UNO_KEYSTORE_PASSWORD !== undefined) return process.env.UNO_KEYSTORE_PASSWORD
    const password_path = keystore.replace(/\.[^./]+$/, '') + '.password'
    return existsSync(password_path) ? readFileSync(password_path, 'utf8').trim() : undefined
}

// Whether a password opens a keystore, for the TUI, which checks it as it is typed: true or false, or undefined when
// keytool cannot tell, like when it is not installed.
export function keystoreOpens(keystore, password) {
    const result = spawnSync(
        jdkTool('keytool'),
        ['-J-Duser.language=en', '-list', '-keystore', keystore, '-storepass:env', PASSWORD_VAR],
        { env: { ...process.env, [PASSWORD_VAR]: password ?? '' }, encoding: 'utf8' },
    )
    if (result.status === 0) return true
    return /password was incorrect|keystore password/i.test(`${result.stdout}${result.stderr}`)
        ? false
        : undefined
}

// The aliases of the keys of a keystore, which also checks its password.
export async function keystoreAliases(keystore, password) {
    const output = await run(
        jdkTool('keytool'),
        [
            '-J-Duser.language=en',
            '-list',
            '-v',
            '-keystore',
            keystore,
            '-storepass:env',
            PASSWORD_VAR,
        ],
        password,
    ).catch((error) => {
        if (/password was incorrect|keystore password/i.test(error.details?.output ?? '')) {
            fail(`The password does not open the keystore ${homePath(keystore)}.`, {
                code: 'signing_failed',
                hint: 'Give it in UNO_KEYSTORE_PASSWORD, or in a .password file next to the keystore.',
            })
        }
        throw error
    })
    return [...output.matchAll(/^Alias name: (.+)$/gm)].map(([, alias]) => alias.trim())
}

// The upload key uno keeps for an app, generated the first time: RSA of 2048 bits, valid for 10000 days, as Google
// Play asks, with a random password in upload.password next to it.
async function uploadKeystore(app_id) {
    const keystore = path.join(ANDROID_DIR, path.basename(app_id), 'upload.jks')
    if (existsSync(keystore)) return { keystore, generated: false }
    const password = randomBytes(18).toString('base64url')
    // keytool writes the keystore itself: its folder and the password are made private first.
    await writePrivate(keystore.replace(/\.jks$/, '.password'), `${password}\n`)
    await run(
        jdkTool('keytool'),
        [
            '-genkeypair',
            '-keystore',
            keystore,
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
            `CN=${app_id}`,
            '-storepass:env',
            PASSWORD_VAR,
            '-keypass:env',
            PASSWORD_VAR,
        ],
        password,
    )
    await writePrivate(keystore, readFileSync(keystore))
    emit('warn', {
        text: `Generated the upload key of ${app_id} in ${homePath(keystore)}, with its password next to it.`,
        hint: 'Keep a copy of both: Google Play takes the updates of the app only signed with this key.',
    })
    return { keystore, generated: true }
}

// The key a release build is signed with, as { keystore, alias, password, generated }: the keystore of --keystore, or
// the upload key uno keeps for the app, generated if it has none.
export async function releaseKey(options, app_id) {
    const { keystore, generated } = options.keystore
        ? { keystore: path.resolve(options.keystore), generated: false }
        : await uploadKeystore(app_id)
    if (!existsSync(keystore)) {
        fail(`Keystore not found: ${options.keystore}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'keystore',
        })
    }
    const password = keystorePassword(keystore)
    if (password === undefined) {
        fail(`There is no password for the keystore ${homePath(keystore)}.`, {
            code: 'signing_failed',
            hint: 'Give it in UNO_KEYSTORE_PASSWORD, or in a .password file next to the keystore.',
        })
    }
    const aliases = await keystoreAliases(keystore, password)
    const alias = options['keystore-alias'] || (aliases.length === 1 ? aliases[0] : undefined)
    if (!alias || !aliases.includes(alias)) {
        fail(
            alias
                ? `The keystore ${homePath(keystore)} has no key ${alias}.`
                : `The keystore ${homePath(keystore)} has ${aliases.length} keys: say which with --keystore-alias.`,
            {
                code: 'invalid_arg',
                exitCode: 2,
                arg: 'keystore-alias',
                options: aliases.map((value) => ({ value })),
            },
        )
    }
    return { keystore, alias, password, generated }
}

// Signs an APK into output: zipalign first, which apksigner needs, then the signatures v1 to v3, without the .idsig of
// v4, which only incremental installs read.
export async function signApk(sdk, input, output, key) {
    const tools = buildTools(sdk)
    const aligned = `${output}.aligned`
    await run(path.join(tools, 'zipalign'), ['-f', '-p', '4', input, aligned])
    try {
        await run(
            path.join(tools, 'apksigner'),
            [
                'sign',
                '--ks',
                key.keystore,
                '--ks-key-alias',
                key.alias,
                '--ks-pass',
                `env:${PASSWORD_VAR}`,
                '--key-pass',
                `env:${PASSWORD_VAR}`,
                '--v4-signing-enabled',
                'false',
                '--out',
                output,
                aligned,
            ],
            key.password,
        )
    } finally {
        await rm(aligned, { force: true })
    }
}

// Signs an AAB into output with jarsigner, as Google Play takes it.
export async function signAab(input, output, key) {
    await run(
        jdkTool('jarsigner'),
        [
            '-keystore',
            key.keystore,
            '-storepass:env',
            PASSWORD_VAR,
            '-keypass:env',
            PASSWORD_VAR,
            '-sigalg',
            'SHA256withRSA',
            '-digestalg',
            'SHA-256',
            '-signedjar',
            output,
            input,
            key.alias,
        ],
        key.password,
    )
}
