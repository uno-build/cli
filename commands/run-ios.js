// Builds the app with `uno build ios`, installs it in an iOS simulator, launches it and shows its console;
// Ctrl+C closes the app.
//
// Usage: uno run ios [--device <name|udid>]
//
// Without --device it uses the booted simulator, or else boots the iPhone with the newest iOS.
// The app sends its console and its errors as messages of the Chrome DevTools Protocol, which the console shows with
// their positions in the bundle mapped back to the sources.
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ansi, colorize, fail } from './bundle/shared.mjs'
import { loadUnoConfig } from './bundle/config.mjs'
import { runNativeConsole } from './bundle/console.mjs'

const cwd = process.cwd()
const buildScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'build-ios.js')
const USAGE = 'Usage: uno run ios [--device <name|udid>]'

function run(command, args) {
    const result = spawnSync(command, args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
    })
    if (result.error) {
        fail(`Failed to run ${command}: ${result.error.message}`)
    }
    if (result.status !== 0) {
        fail(`${command} ${args.join(' ')} failed with exit code ${result.status}.`)
    }

    return result.stdout.trim()
}

function step(message) {
    console.log(`${colorize('=>', ansi.dim)} ${message}`)
}

function parseArgs() {
    const args = process.argv.slice(2)
    if (args.length === 0) {
        return undefined
    }
    if (args.length !== 2 || args[0] !== '--device') {
        fail(USAGE)
    }

    return args[1]
}

// The simulators by iOS version, newest first; simctl names each runtime like com.apple.CoreSimulator.SimRuntime.iOS-26-5.
function listSimulators() {
    const { devices } = JSON.parse(
        run('xcrun', ['simctl', 'list', 'devices', 'available', '--json']),
    )
    const simulators = []

    for (const [runtime, runtime_devices] of Object.entries(devices)) {
        const match = /\.iOS-(\d+)-(\d+)$/.exec(runtime)
        if (!match) {
            continue
        }

        for (const device of runtime_devices) {
            simulators.push({
                ...device,
                os: `${match[1]}.${match[2]}`,
                version: Number(match[1]) * 100 + Number(match[2]),
            })
        }
    }

    return simulators.sort((left, right) => right.version - left.version)
}

function pickSimulator(device) {
    const simulators = listSimulators()

    if (device) {
        const simulator = simulators.find(
            (candidate) => candidate.udid === device || candidate.name === device,
        )
        if (!simulator) {
            fail(
                `iOS simulator not found: ${device}. List them with \`xcrun simctl list devices available\`.`,
            )
        }
        return simulator
    }

    const simulator =
        simulators.find((candidate) => candidate.state === 'Booted') ??
        simulators.find((candidate) => candidate.name.startsWith('iPhone'))
    if (!simulator) {
        fail('No iOS simulator available. Add one in Xcode > Settings > Components.')
    }

    return simulator
}

function main() {
    const device = parseArgs()
    if (process.platform !== 'darwin') {
        fail('Running on iOS requires macOS with Xcode.')
    }

    const uno_config = loadUnoConfig(cwd)
    const simulator = pickSimulator(device)

    const build = spawnSync(process.execPath, [buildScript], { cwd, stdio: 'inherit' })
    if (build.status !== 0) {
        process.exit(build.status ?? 1)
    }

    const info_plist_path = path.join(cwd, 'platforms/ios/Info.plist')
    const name = run('plutil', ['-extract', 'CFBundleExecutable', 'raw', info_plist_path])
    const bundle_id = run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', info_plist_path])
    const app_path = path.join(cwd, uno_config.dist, 'build/ios', `${name}.app`)

    console.log()
    step(`${simulator.name} ${colorize(`(iOS ${simulator.os}, ${simulator.udid})`, ansi.dim)}`)
    if (simulator.state !== 'Booted') {
        run('xcrun', ['simctl', 'boot', simulator.udid])
    }
    run('open', ['-a', 'Simulator'])
    run('xcrun', ['simctl', 'install', simulator.udid, app_path])

    step(
        `Launching ${colorize(bundle_id, ansi.cyan)} ${colorize('(Ctrl+C closes the app)', ansi.dim)}\n`,
    )
    // simctl passes the variables that start with SIMCTL_CHILD_ to the app, without the prefix.
    runNativeConsole(
        cwd,
        'xcrun',
        [
            'simctl',
            'launch',
            '--console-pty',
            '--terminate-running-process',
            simulator.udid,
            bundle_id,
        ],
        { ...process.env, SIMCTL_CHILD_UNO_CDP: 'true' },
    )
}

main()
