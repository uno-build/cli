// Builds the app for the platform given, with the options in uno.config.json or in the file given
// with --config. Each platform is a script of its own in build/, which build.js runs with the
// other arguments as flags. "uno build --help" lists the options, generated from ARGS.
//
// Usage: uno build [ios] [--target simulator|device]
//                  [--identity <name|sha1> | --identity-p12 <file>] [--profile <file>]
//                  [--config <file>] [--auto]
//
// The identities and profiles a device build is signed with come from "uno credentials".
import { existsSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
    defineArgs,
    fail,
    firstAsFlag,
    parseFlags,
    resolveQuestions,
    run,
    wasAsked,
} from '../lib/args.js'
import { gutterEnv, section } from '../lib/style.js'

const BUILDERS = join(dirname(fileURLToPath(import.meta.url)), 'build')

function checkConfig(file) {
    const path = resolve(file)
    return existsSync(path) && statSync(path).isFile() ? true : `Config file not found: ${file}`
}

// The kinds of identity that sign iOS apps; the keychain may also have ones for macOS.
const IOS_IDENTITY = /^(Apple|iPhone) (Development|Developer|Distribution):/

// The valid code signing identities of the keychain that sign iOS apps, as options of
// --identity: their names, which codesign takes, or their SHA-1 when two have the same name.
// Looked up once, and only when asked or checked. Without any, the build stops and says how to
// make one: the keychain may not exist, be empty or not be readable here.
let identities
function signingIdentities() {
    if (identities) return identities
    const result = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
        encoding: 'utf8',
    })
    const found = [...(result.stdout ?? '').matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"$/gm)]
        .map(([, hash, name]) => ({ hash, name }))
        .filter(({ name }) => IOS_IDENTITY.test(name))
    // --identity also takes the SHA-1, which "uno credentials" prints.
    const repeated = (name) => found.filter((identity) => identity.name === name).length > 1
    identities = found.map(({ hash, name }) =>
        repeated(name)
            ? { value: hash, label: name, hint: hash.slice(0, 8) }
            : { value: name, aliases: [hash] },
    )
    if (identities.length === 0) {
        fail(
            'There is no signing identity for iOS in the keychain. Create one with: uno credentials ios --action identity',
        )
    }
    return identities
}

// Empty when there is none: --identity is used then.
function checkP12(file) {
    if (!file) return true
    if (!existsSync(resolve(file))) return `Identity file not found: ${file}`
    return file.endsWith('.p12') ? true : `Not a .p12 file: ${file}`
}

// Empty when there is none: the one of uno credentials is used then.
function checkProfile(file) {
    if (!file) return true
    const path = resolve(file)
    if (!existsSync(path) || !statSync(path).isFile())
        return `Provisioning profile not found: ${file}`
    return file.endsWith('.mobileprovision') ? true : `Not a .mobileprovision file: ${file}`
}

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform should we build?',
        options: [{ value: 'ios', label: 'iOS' }],
        default: 'ios',
    },
    target: {
        badge: 'target',
        description: 'Where should it run?',
        options: [
            { value: 'simulator', label: 'Simulator' },
            { value: 'device', label: 'Device' },
        ],
        default: 'simulator',
        when: (args) => args.platform === 'ios',
    },
    // A device only runs an app signed with an identity of the keychain and a provisioning
    // profile that includes it.
    // On a machine without the identity in a keychain, like a build server, it comes in a .p12,
    // which "uno credentials" leaves in ~/.uno/credentials/apple/identities. Its password goes
    // in UNO_IDENTITY_PASSWORD, out of the command line. Never asked.
    'identity-p12': {
        description:
            'With --target device: a .p12 with the signing identity, instead of --identity',
        default: () => process.env.UNO_IDENTITY_P12 ?? '',
        validate: checkP12,
        ask: false,
        when: (args) => args.target === 'device',
    },
    identity: {
        badge: 'identity',
        description: 'Which identity should sign it?',
        options: signingIdentities,
        default: () => signingIdentities()[0].value,
        when: (args) => args.target === 'device' && !args['identity-p12'],
    },
    // Never asked: without it, the build uses the one "uno credentials" made for the app.
    profile: {
        description:
            'With --target device: a provisioning profile, instead of the one of uno credentials',
        default: '',
        validate: checkProfile,
        ask: false,
        when: (args) => args.target === 'device',
    },
    config: {
        badge: 'config',
        description: 'Config file with the build options',
        default: 'uno.config.json',
        validate: checkConfig,
        // Never asked: the project's own uno.config.json, unless --config names another.
        ask: false,
    },
})

// The arguments the builder takes, as flags: all but the platform, which picks the builder.
function builderFlags(args) {
    return Object.entries(args)
        .filter(([name, value]) => name !== 'platform' && value !== '')
        .flatMap(([name, value]) => [`--${name}`, value])
}

async function main() {
    const flags = parseFlags(ARGS, {
        description: 'Builds the app for the platform given, with the options in uno.config.json.',
        argv: firstAsFlag(process.argv.slice(2), 'platform'),
    })
    // Above the questions, in the gutter defineArgs fitted to their badges.
    console.log(`${section('Building...')}\n`)
    const args = await resolveQuestions(ARGS, flags, { printCommand: false })
    // The steps of the build go apart from the questions.
    if (wasAsked(args)) console.log()

    // The builder prints its steps in this gutter, so they line up with the questions.
    const builder = join(BUILDERS, `${args.platform}.mjs`)
    const result = spawnSync(process.execPath, [builder, ...builderFlags(args)], {
        stdio: 'inherit',
        env: gutterEnv(),
    })
    if (result.status !== 0) fail(`The ${args.platform} build failed.`)
}

run(main)
