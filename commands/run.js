// Builds the app for the platform given, installs it where it runs and launches it, with its
// console as log events, until Ctrl+C closes it, or --timeout, or with --exit-on-error its first
// error. For iOS it asks where: a simulator or a connected iPhone or
// iPad, which says what to build for, and for a device also the team of Xcode that signs it. For
// Android it asks where too: an emulator, which it boots when it is not running, or a connected
// device. For the web it serves the app, bundling it again on each change, and opens it in the
// browser.
// With --build, it installs and runs a build of the history of the project as it is, without building
// it again: on the devices of the kind it takes, or for the web its site, served as it is.
// Without --platform, it is the one of the build or the device given, or else the web.
// Each platform is a script of its own in run/, which run.js runs with the arguments as flags.
// "uno run --help" lists the options, generated from ARGS.
//
// Usage: uno run [--build <id>] [--platform ios|android|web] [--device <udid|serial|name>] [--team <id|name>]
//                [--config <file>] [--timeout <seconds>] [--exit-on-error]
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseFlags, resolveArgs, run } from '../lib/args.js'
import { forward } from '../lib/output.js'
import { asFlags, teamId } from './build/ios/args.mjs'
import { ARGS, buildTarget, findDevice, platformMismatch } from './run/args.mjs'

const RUNNERS = join(dirname(fileURLToPath(import.meta.url)), 'run')

// The questions live in run/args.mjs, which the TUI asks too.
export { ARGS }

async function main() {
    const flags = parseFlags(ARGS, {
        description:
            'Builds the app, installs it on a simulator, an emulator or a device and launches it, with its console.',
    })
    const args = resolveArgs(ARGS, flags)
    // The file of the build of --build, which the runner installs instead of building.
    const built = buildTarget(args.build)
    if (built && built.platform !== args.platform) platformMismatch(args)

    // The web runner serves the app and opens it in the browser: it takes no device nor team.
    if (args.platform === 'web') {
        const { config, timeout } = args
        const web_args = asFlags({ config, timeout, 'exit-on-error': args['exit-on-error'], site: built?.file ?? '' })
        return forward(join(RUNNERS, 'web.mjs'), web_args, {
            failure: 'Running on the web failed.',
        })
    }

    // The runner gets the device by UDID, and for iOS what to build for, which the device says.
    const { platform, build: _build, ...rest } = args
    const device = findDevice(platform, args.device)
    if (rest.team) rest.team = teamId(rest.team)
    if (platform === 'ios') rest.target = device.kind
    if (built) rest[platform === 'ios' ? 'app' : 'apk'] = built.file
    const runner_args = asFlags({ ...rest, device: device.udid })
    return forward(join(RUNNERS, `${platform}.mjs`), runner_args, {
        failure: `Running on ${device.name} failed.`,
    })
}

run(main)
