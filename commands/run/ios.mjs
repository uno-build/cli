// Builds the app with build/ios.mjs, installs it on the simulator or the device given, launches it
// and shows its console; Ctrl+C closes the app. "uno run ios" runs it through commands/run.js,
// which passes its gutter in UNO_GUTTER.
//
// The app sends its console and its errors as messages of the Chrome DevTools Protocol, which the
// console shows with their positions in the bundle mapped back to the sources. Both simctl and
// devicectl give the app the variables of their environment that start with SIMCTL_CHILD_ or
// DEVICECTL_CHILD_, without the prefix, and pass its output on.
//
// Usage: node commands/run/ios.mjs --device <udid> --target simulator|device
//            [--identity <name|sha1> | --identity-p12 <file>] [--profile <file>] [--config <file>]
import { existsSync } from 'node:fs'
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
import { profilePath } from '../credentials/apple.mjs'
import { runNativeConsole } from '../bundle/console.mjs'
import { iosDevices } from './devices.mjs'

const cwd = process.cwd()
const BUILDER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'ios.mjs')
const INFO_PLIST = path.join(cwd, 'platforms/ios/Info.plist')
const USAGE =
    'Usage: node commands/run/ios.mjs --device <udid> --target simulator|device [--identity <name|sha1> | --identity-p12 <file>] [--profile <file>] [--config <file>]'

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

function infoPlist(key) {
    return exec('plutil', ['-extract', key, 'raw', INFO_PLIST])
}

// The UDIDs a provisioning profile lets install the app.
async function provisionedDevices(profile_path) {
    const decoded = await exec('security', ['cms', '-D', '-i', profile_path])
    const result = spawnSync('plutil', ['-extract', 'ProvisionedDevices', 'json', '-o', '-', '-'], {
        input: decoded,
        encoding: 'utf8',
    })
    return result.status === 0 ? JSON.parse(result.stdout) : []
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

// A device only installs an app whose profile has its UDID, and devicectl would fail with an
// error that does not say so: the profile the build will sign with, --profile or the one of uno
// credentials, is checked before building, so it fails before the wait. Without a profile it
// is left to the build, which says how to make one.
async function checkDeviceInProfile(device, options, bundle_id) {
    const profile_path = options.profile
        ? path.resolve(cwd, options.profile)
        : profilePath(bundle_id)
    if (!existsSync(profile_path)) return
    if ((await provisionedDevices(profile_path)).includes(device.udid)) return
    fail(
        `${device.name} (${device.udid}) is not in the provisioning profile of the app. Register it in the team, in Xcode by running any app on it or at developer.apple.com → Devices, then make the profile again with: uno credentials ios --action profile`,
    )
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
    )
}

function launch(command, args, env, bundle_id) {
    console.log(
        `${row(`Launching ${colorize(bundle_id, colors.cyan)} ${colorize('(Ctrl+C closes the app)', colors.dim)}`)}\n`,
    )
    runNativeConsole(cwd, command, args, { ...process.env, ...env })
}

async function main() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                device: { type: 'string' },
                target: { type: 'string' },
                identity: { type: 'string' },
                'identity-p12': { type: 'string' },
                profile: { type: 'string' },
                config: { type: 'string', default: 'uno.config.json' },
            },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
    if (process.platform !== 'darwin') fail('Running on iOS requires macOS with Xcode.')
    const device = iosDevices().find((candidate) => candidate.udid === options.device)
    if (!device) fail(`There is no iOS simulator or connected device ${options.device}.\n${USAGE}`)

    const bundle_id = await infoPlist('CFBundleIdentifier')
    if (device.kind === 'device') await checkDeviceInProfile(device, options, bundle_id)

    // The build prints its own steps and its Completed line.
    const { device: _device, ...build_options } = options
    const build_args = Object.entries(build_options)
        .filter(([, value]) => value !== undefined && value !== '')
        .flatMap(([name, value]) => [`--${name}`, value])
    const build = spawnSync(process.execPath, [BUILDER, ...build_args], { cwd, stdio: 'inherit' })
    if (build.status !== 0) process.exit(build.status ?? 1)

    const uno_config = loadUnoConfig(cwd, options.config)
    const name = await infoPlist('CFBundleExecutable')
    const app_path = path.join(cwd, uno_config.dist, 'build/ios', device.kind, `${name}.app`)
    if (!existsSync(app_path)) fail(`The build did not leave ${path.relative(cwd, app_path)}.`)

    if (device.kind === 'simulator') await runOnSimulator(device, app_path, bundle_id)
    else await runOnDevice(device, app_path, bundle_id)
}

run(main)
