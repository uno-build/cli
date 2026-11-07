// Builds the app for the platform given, installs it where it runs and launches it, showing its
// console until Ctrl+C closes it. For iOS it asks where: a simulator or a connected iPhone or
// iPad, which says what to build for, and for a device also the team of Xcode that signs it. For
// the web it serves the app, bundling it again on each change, and opens it in the browser.
// Each platform is a script of its own in run/, which run.js runs with the arguments as flags.
// "uno run --help" lists the options, generated from ARGS.
//
// Usage: uno run [ios|web] [--device <udid|name>] [--team <id|name>] [--config <file>] [--auto]
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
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
import { asFlags, CONFIG_ARG, teamArg, teamId } from './build/ios/args.mjs'
import { iosDevices } from './run/devices.mjs'

const RUNNERS = join(dirname(fileURLToPath(import.meta.url)), 'run')

// Looked up once: they are asked, checked and passed on.
let devices
function iosDeviceList() {
    devices ??= iosDevices()
    if (devices.length === 0) {
        fail(
            'There is no iOS simulator, nor a connected iPhone or iPad. Add a simulator in Xcode → Settings → Components.',
        )
    }
    return devices
}

// The device given, by its UDID, which the question answers with, or by its name.
function findDevice(given) {
    return iosDeviceList().find((device) => device.udid === given || device.name === given)
}

const forDevice = (args) => args.platform === 'ios' && findDevice(args.device)?.kind === 'device'

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform should we run?',
        options: [
            { value: 'ios', label: 'iOS' },
            { value: 'web', label: 'Web' },
        ],
        default: 'ios',
    },
    device: {
        badge: 'device',
        description: 'Where should it run?',
        options: () =>
            iosDeviceList().map((device) => ({
                value: device.udid,
                label: device.name,
                // Simulator or device, which says what to build for; the name has the model.
                hint: `(${device.kind}, ${device.os}${device.booted ? ', booted' : ''})`,
                aliases: [device.name],
            })),
        default: () => iosDeviceList()[0].udid,
        when: (args) => args.platform === 'ios',
    },
    team: teamArg(forDevice),
    config: CONFIG_ARG,
})

async function main() {
    const flags = parseFlags(ARGS, {
        description:
            'Builds the app, installs it on a simulator or a device and launches it, with its console.',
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

    // The runner gets the device by UDID, and what to build for, which the device says.
    const { platform, ...rest } = args
    const device = findDevice(args.device)
    if (rest.team) rest.team = teamId(rest.team)
    const runner_args = asFlags({ ...rest, device: device.udid, target: device.kind })
    const result = spawnSync(process.execPath, [join(RUNNERS, `${platform}.mjs`), ...runner_args], {
        stdio: 'inherit',
        env: gutterEnv(),
    })
    if (result.status !== 0) fail(`Running on ${device.name} failed.`)
}

run(main)
