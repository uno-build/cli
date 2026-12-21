// The app id where the TUI needs it: uno create leaves a provisional one (see lib/app-id.js), and what
// registers it, a signed build or a run on an iPhone or an iPad, a store build of Android, or a
// provisioning profile, asks the real one, while the project has the provisional one. The answer is
// set right there, in the dialog, with "uno app-id --set", which registers it in Apple first: when
// another team has it, or it cannot be set, the dialog says so and asks it again, keeping the answers
// above it.
import { ARGS as APP_ID_ARGS } from '../../commands/app-id/args.mjs'
import { PROVISIONAL_PREFIX, isProvisional } from '../../lib/app-id.js'
import { projectBundleId } from '../../lib/apple.js'
import { projectPackageName } from '../../lib/google.js'
import { runUno } from './runner.js'

function appIdOf(dir, platform) {
    return platform === 'android' ? projectPackageName(dir) : projectBundleId(dir)
}

// Whether the project of a folder has the provisional app id, on a platform, ios or android.
export function provisionalAppId(dir, platform) {
    return isProvisional(appIdOf(dir, platform))
}

// The question of the app id, asked when needs(args) holds and the project of dir, or else of the
// folder the TUI is in when it is asked, has the provisional one on the platform of args, or the one
// given. team(args) is the team of Apple that signs what it is asked for, which the app id is
// registered in, or undefined when it is not known.
// A caller that owns a cancellable dialog can run the command in its own session.
export function appIdArg(needs, options = {}) {
    const { dir, platform, team = () => undefined, execute = runUno } = options
    return {
        ...APP_ID_ARGS.set,
        description: 'The app id for the App Store and Google Play',
        warning: 'It cannot change once the app is published.',
        // The example is of the project: uno.build.mygame → com.example.mygame.
        placeholder: (args) => {
            const id = appIdOf(dir ?? process.cwd(), platform ?? args.platform)
            return `com.example.${isProvisional(id) ? id.slice(PROVISIONAL_PREFIX.length) : 'mygame'}`
        },
        default: undefined,
        required: true,
        when: (args) =>
            needs(args) && provisionalAppId(dir ?? process.cwd(), platform ?? args.platform),
        confirm: {
            text: 'Setting it, and asking Apple whether it is free',
            run: async (id, args) => {
                const signer = team(args)
                await execute([
                    'app-id',
                    '--set',
                    id,
                    ...(signer ? ['--team', signer] : []),
                    ...(dir ? ['--dir', dir] : []),
                ])
                return true
            },
        },
    }
}
