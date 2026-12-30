// The app id of a project, the bundle id of iOS and the application id of Android, which uno create
// leaves provisional, uno.build.<title> (see lib/app-id.js). Without --set its result says which it
// is: { appId, ios, android, provisional }. --set writes another one into the Xcode project and the
// Android project, after Apple says it is free.
//
// Usage: uno app-id [--dir <project>]
//        uno app-id --set <id> [--team <team id>] [--dir <project>]
//
// Apple has each bundle id in one team only, and a team that registers one keeps it: with a team key
// that uno keeps, the one of --team or else the only one, --set registers it in its team first, and
// fails with bundle_id_taken, writing nothing, when another team has it. Without a key, Xcode or the
// profile created registers it later. Google Play has no such question: the first .aab uploaded in
// the Play Console registers it, and it cannot be changed. The provisioning profiles kept for the project for another
// app id no longer sign it, which it warns of. Its result is { appId, previous, platforms, apple },
// apple being { team, registered } when it asked Apple, registered false when the team had it, or
// null.
import { resolve } from 'node:path'
import { isProvisional, projectAppIds, writeAppId } from '../lib/app-id.js'
import { createToken, ensureBundleId } from '../lib/apple.js'
import { fail, parseFlags, resolveArgs, run } from '../lib/args.js'
import { savedApiKeys, savedProfiles } from '../lib/credentials.js'
import { CommandError, emit } from '../lib/output.js'
import { projectConfig } from '../lib/projects.js'
import { coversBundle } from './build/ios/sign.mjs'
import { ARGS } from './app-id/args.mjs'
import { keyWithTeam } from './credentials/ios/api-key.mjs'

export { ARGS }

// The team key that registers the app id: the one of the team given, or else the only one kept.
// undefined when there is none.
async function registeringKey(team) {
    const keys = savedApiKeys()
    if (!team) return keys.length === 1 ? keyWithTeam(keys[0]).catch(() => keys[0]) : undefined
    for (const key of keys) {
        const found = await keyWithTeam(key).catch(() => key)
        if (found.team === team || found.issuerId === team) return found
    }
    return undefined
}

// Registers the app id in the team of the key, or finds it there: { team, registered }. Fails with
// bundle_id_taken when another team has it; without an answer from Apple it warns and gives null,
// so that the app id is still set.
async function register(key, id, title) {
    try {
        const token = createToken({ keyId: key.keyId, issuerId: key.issuerId, keyPath: key.file })
        const { registered } = await ensureBundleId(token, id, { appName: title })
        return { team: key.team ?? null, registered }
    } catch (error) {
        if (!(error instanceof CommandError) || error.code === 'bundle_id_taken') throw error
        emit('warn', {
            text: `Apple did not say whether ${id} is free: ${error.message}`,
            hint: 'Xcode, or the profile created, registers it later, and fails then if another team has it.',
        })
        return null
    }
}

async function main() {
    const args = resolveArgs(
        ARGS,
        parseFlags(ARGS, {
            description:
                'Says the app id of the project, the bundle id of iOS and the application id of Android, or sets it with --set.',
        }),
    )
    const root = resolve(args.dir)
    const config = projectConfig(root)
    if (!config) {
        fail(`There is no uno.config.json in ${root}.`, {
            code: 'no_project',
            hint: 'Run it in the folder of a project, or pass it with --dir.',
        })
    }
    const ids = projectAppIds(root)
    const current = ids.ios ?? ids.android
    if (!ids.ios && !ids.android) {
        fail('The project has neither platforms/ios nor platforms/android, which have the app id.', {
            code: 'no_platform',
        })
    }
    if (!args.set) {
        return { appId: current, ...ids, provisional: isProvisional(current) }
    }

    const id = args.set
    let apple = null
    if (ids.ios) {
        const key = await registeringKey(args.team)
        if (key) apple = await register(key, id, config.title)
        else {
            const keys = savedApiKeys().length
            emit('info', {
                text: `${
                    args.team
                        ? `uno keeps no team key of the team ${args.team}`
                        : keys === 0
                          ? 'uno keeps no team key of App Store Connect'
                          : `uno keeps keys of ${keys} teams, and --team says which one`
                }: ${id} is registered in Apple later, by Xcode or by the profile created.`,
            })
        }
    }

    // The profiles kept for the project that are not for this app id no longer sign it.
    const stale = config.id
        ? savedProfiles([config.id]).filter((profile) => !coversBundle(profile.appId, id))
        : []
    if (stale.length > 0) {
        emit('warn', {
            text: `The ${stale.map((profile) => profile.distribution).join(', ')} provisioning ${stale.length > 1 ? 'profiles' : 'profile'} of the project ${stale.length > 1 ? 'are' : 'is'} for ${stale[0].appId}, and no longer sign it.`,
            hint: 'Remove them and create them again in Credentials, or with uno credentials --platform ios --type profile.',
        })
    }

    const platforms = writeAppId(root, id)
    if (platforms.includes('android')) {
        emit('info', {
            text: `Google Play takes ${id} with the first .aab uploaded in the Play Console.`,
        })
    }
    return { appId: id, previous: current, platforms, apple }
}

run(main)
