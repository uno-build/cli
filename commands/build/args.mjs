// The arguments uno build and uno run share: the signing of a device build, and the config file.
// Each command says when the build is for a device, which they ask differently: build with its
// target, run with the device it runs on.
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { signingIdentities } from '../credentials/apple.mjs'

function checkConfig(file) {
    const path = resolve(file)
    return existsSync(path) && statSync(path).isFile() ? true : `Config file not found: ${file}`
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

// The arguments of the signing of a device build, for when forDevice(args) holds.
export function signingArgs(forDevice) {
    return {
        // A device only runs an app signed with an identity of the keychain and a provisioning
        // profile that includes it.
        // On a machine without the identity in a keychain, like a build server, it comes in a
        // .p12, which "uno credentials" leaves in ~/.uno/credentials/apple/identities. Its
        // password goes in UNO_IDENTITY_PASSWORD, out of the command line. Never asked.
        'identity-p12': {
            description: 'For a device: a .p12 with the signing identity, instead of --identity',
            default: () => process.env.UNO_IDENTITY_P12 ?? '',
            validate: checkP12,
            ask: false,
            when: forDevice,
        },
        identity: {
            badge: 'identity',
            description: 'Which identity should sign it?',
            options: signingIdentities,
            default: () => signingIdentities()[0].value,
            when: (args) => forDevice(args) && !args['identity-p12'],
        },
        // Never asked: without it, the build uses the one "uno credentials" made for the app.
        profile: {
            description:
                'For a device: a provisioning profile, instead of the one of uno credentials',
            default: '',
            validate: checkProfile,
            ask: false,
            when: forDevice,
        },
    }
}

export const CONFIG_ARG = {
    badge: 'config',
    description: 'Config file with the build options',
    default: 'uno.config.json',
    validate: checkConfig,
    // Never asked: the project's own uno.config.json, unless --config names another.
    ask: false,
}

// Arguments as flags, without the ones left empty.
export function asFlags(args) {
    return Object.entries(args)
        .filter(([, value]) => value !== '')
        .flatMap(([name, value]) => [`--${name}`, value])
}
