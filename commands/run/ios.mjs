// Builds the app with build/ios/build.mjs, installs it on the simulator or the device given, launches it
// and shows its console; Ctrl+C closes the app. "uno run ios" runs it through commands/run.js,
// which passes its gutter in UNO_GUTTER.
//
// The app sends its console and its errors as messages of the Chrome DevTools Protocol, which the
// console shows with their positions in the bundle mapped back to the sources. Both simctl and
// devicectl give the app the variables of their environment that start with SIMCTL_CHILD_ or
// DEVICECTL_CHILD_, without the prefix, and pass its output on.
//
// Usage: node commands/run/ios.mjs --device <udid> --target simulator|device [--team <id>]
//            [--config <file>]
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fail, run } from '../../lib/args.js'
import { spinner } from '../../lib/spinner.js'
import { colorize, colors, row, success } from '../../lib/style.js'
import { loadUnoConfig } from '../bundle/config.mjs'
import { runNativeConsole } from '../bundle/console.mjs'
import { iosDevices } from './devices.mjs'

const cwd = process.cwd()
const BUILDER = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'build',
    'ios',
    'build.mjs',
)
const USAGE =
    'Usage: node commands/run/ios.mjs --device <udid> --target simulator|device [--team <id>] [--config <file>]'

// Runs a tool and resolves with its stdout. It does not block, so the spinner of the step keeps
// turning, and its stderr is kept for the error instead of breaking the spinner line.
function exec(command, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) =>
            reject(new Error(`Failed to run ${command}: ${error.message}`)),
        )
        child.on('close', (code) => {
            if (code === 0) return resolve(stdout.trim())
            const output = stderr.trim() ? `\n${stderr.trim()}` : ''
            reject(
                new Error(`${command} ${args.join(' ')} failed with exit code ${code}.${output}`),
            )
        })
    }).catch((error) => fail(error.message))
}

async function runOnSimulator(device, app_path, bundle_id) {
    if (!device.booted) {
        await spinner(`Booting ${device.name}`, () =>
            exec('xcrun', ['simctl', 'boot', device.udid]),
        )
    }
    await exec('open', ['-a', 'Simulator'])
    await spinner(`Installing on ${device.name}`, () =>
        exec('xcrun', ['simctl', 'install', device.udid, app_path]),
    )
    launch(
        'xcrun',
        [
            'simctl',
            'launch',
            '--console-pty',
            '--terminate-running-process',
            device.udid,
            bundle_id,
        ],
        { SIMCTL_CHILD_UNO_CDP: 'true' },
        bundle_id,
    )
}

// Whether the device is locked: it does not open apps then. devicectl only writes JSON to a file.
async function isLocked(device) {
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-lock-'))
    const json_path = path.join(work_dir, 'lock.json')
    try {
        await exec('xcrun', [
            'devicectl',
            'device',
            'info',
            'lockState',
            '--device',
            device.udid,
            '--json-output',
            json_path,
        ])
        return JSON.parse(await readFile(json_path, 'utf8')).result.passcodeRequired === true
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}

// Waits, with a spinner, until the device is unlocked, checking each second.
async function waitUntilUnlocked(device) {
    if (!(await isLocked(device))) return
    await spinner(
        `Unlock ${device.name} to launch the app`,
        async () => {
            while (await isLocked(device)) await new Promise((done) => setTimeout(done, 1000))
        },
        { done: success(`${device.name} is unlocked`) },
    )
}

// iOS does not open an app signed by a developer the device does not trust yet: the first time,
// with a free account or a new certificate, it has to be trusted on the device.
function untrustedHint(stderr) {
    if (!/not been explicitly trusted|untrusted developer|invalid code signature/i.test(stderr)) {
        return undefined
    }
    return 'Trust the developer on the device, in Settings → General → VPN & Device Management, and run it again.'
}

async function runOnDevice(device, app_path, bundle_id) {
    await spinner(`Installing on ${device.name}`, () =>
        exec('xcrun', ['devicectl', 'device', 'install', 'app', '--device', device.udid, app_path]),
    )
    await waitUntilUnlocked(device)
    launch(
        'xcrun',
        [
            'devicectl',
            'device',
            'process',
            'launch',
            '--console',
            '--terminate-existing',
            '--device',
            device.udid,
            bundle_id,
        ],
        { DEVICECTL_CHILD_UNO_CDP: 'true' },
        bundle_id,
        { failureHint: untrustedHint },
    )
}

function launch(command, args, env, bundle_id, options = {}) {
    console.log(
        `${row(`Launching ${colorize(bundle_id, colors.cyan)} ${colorize('(Ctrl+C closes the app)', colors.dim)}`)}\n`,
    )
    runNativeConsole(cwd, command, args, { ...process.env, ...env }, options)
}

async function main() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                device: { type: 'string' },
                target: { type: 'string' },
                team: { type: 'string' },
                config: { type: 'string', default: 'uno.config.json' },
            },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
    if (process.platform !== 'darwin') fail('Running on iOS requires macOS with Xcode.')
    const device = iosDevices().find((candidate) => candidate.udid === options.device)
    if (!device) fail(`There is no iOS simulator or connected device ${options.device}.\n${USAGE}`)

    // The build prints its own steps and its Completed line. For a device, it gets the device too,
    // which Xcode registers in the team.
    const { device: _device, ...build_options } = options
    if (device.kind === 'device') build_options.device = device.udid
    const build_args = Object.entries(build_options)
        .filter(([, value]) => value !== undefined && value !== '')
        .flatMap(([name, value]) => [`--${name}`, value])
    const build = spawnSync(process.execPath, [BUILDER, ...build_args], { cwd, stdio: 'inherit' })
    if (build.status !== 0) process.exit(build.status ?? 1)

    // The build leaves only the app it built in its folder. Its bundle id is the one Xcode wrote
    // into its Info.plist, from the project.
    const uno_config = loadUnoConfig(cwd, options.config)
    // A device build goes apart, into run/ios/device: it has only what that device needs (see
    // build/ios/build.mjs).
    const build_dir =
        device.kind === 'device'
            ? path.join(cwd, uno_config.dist, 'run/ios/device')
            : path.join(cwd, uno_config.dist, 'build/ios/simulator')
    const app = existsSync(build_dir)
        ? readdirSync(build_dir).find((file) => file.endsWith('.app'))
        : undefined
    if (!app) fail(`The build did not leave an app in ${path.relative(cwd, build_dir)}.`)
    const app_path = path.join(build_dir, app)
    const bundle_id = await exec('plutil', [
        '-extract',
        'CFBundleIdentifier',
        'raw',
        path.join(app_path, 'Info.plist'),
    ])

    if (device.kind === 'simulator') await runOnSimulator(device, app_path, bundle_id)
    else await runOnDevice(device, app_path, bundle_id)
}

run(main)
