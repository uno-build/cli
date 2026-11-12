// Builds the app for the platform given, installs it where it runs and launches it, showing its
// console until Ctrl+C closes it. For iOS it asks where: a simulator or a connected iPhone or
// iPad, which says what to build for, and for a device also the team of Xcode that signs it. For
// Android it asks where too: an emulator, which it boots when it is not running, or a connected
// device. For the web it serves the app, bundling it again on each change, and opens it in the
// browser.
// Each platform is a script of its own in run/, which run.js runs with the arguments as flags.
// "uno run --help" lists the options, generated from ARGS.
//
// Usage: uno run [ios|android|web] [--device <udid|serial|name>] [--team <id|name>] [--config <file>] [--auto]
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fail, firstAsFlag, parseFlags, resolveQuestions, run, wasAsked } from '../lib/args.js'
import { gutterEnv, section } from '../lib/style.js'
import { asFlags, teamId } from './build/ios/args.mjs'
import { ARGS, findDevice } from './run/args.mjs'

const RUNNERS = join(dirname(fileURLToPath(import.meta.url)), 'run')

// The questions live in run/args.mjs, which the TUI asks too.
export { ARGS }

async function main() {
    const flags = parseFlags(ARGS, {
        description:
            'Builds the app, installs it on a simulator, an emulator or a device and launches it, with its console.',
        argv: firstAsFlag(process.argv.slice(2), 'platform'),
    })
    console.log(`${section('run', { background: 'lilac', bold: true })}\n`)
    const args = await resolveQuestions(ARGS, flags, { printCommand: false })
    if (wasAsked(args)) console.log()

    // The web runner serves the app and opens it in the browser: it only takes the config.
    if (args.platform === 'web') {
        const result = spawnSync(
            process.execPath,
            [join(RUNNERS, 'web.mjs'), ...asFlags({ config: args.config })],
            { stdio: 'inherit', env: gutterEnv() },
        )
        if (result.status !== 0) fail('Running on the web failed.')
        return
    }

    // The runner gets the device by UDID, and for iOS what to build for, which the device says.
    const { platform, ...rest } = args
    const device = findDevice(platform, args.device)
    if (rest.team) rest.team = teamId(rest.team)
    if (platform === 'ios') rest.target = device.kind
    const runner_args = asFlags({ ...rest, device: device.udid })
    const result = spawnSync(process.execPath, [join(RUNNERS, `${platform}.mjs`), ...runner_args], {
        stdio: 'inherit',
        env: gutterEnv(),
    })
    if (result.status !== 0) fail(`Running on ${device.name} failed.`)
}

run(main)
