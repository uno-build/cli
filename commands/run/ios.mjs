// Builds the app with build/ios/build.mjs, installs it on the simulator or the device given, launches it
// and passes its console on as log events, until Ctrl+C closes the app, or --timeout, or with
// --exit-on-error its first error. "uno run --platform ios" runs it through commands/run.js. Its result is
// { platform, device, app, bundleId, ended, logs, errors } (see runNativeConsole).
//
// With --app, it installs that app instead of building one: an .app, or an .ipa, whose app it takes
// out of it first, like a build of the history (see uno run --build).
//
// The app sends its console and its errors as messages of the Chrome DevTools Protocol, which the
// log events have with their positions in the bundle mapped back to the sources. Both simctl and
// devicectl give the app the variables of their environment that start with SIMCTL_CHILD_ or
// DEVICECTL_CHILD_, without the prefix, and pass its output on. A device with iOS 16 or older,
// which devicectl does not reach, goes through ios-deploy instead (see runOnLegacyDevice).
//
// Usage: node commands/run/ios.mjs --device <udid> --target simulator|device [--team <id> | --app <.app|.ipa>]
//            [--config <file>] [--timeout <seconds>] [--exit-on-error]
import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { emit, emitExec, fail, forward, run, step } from '../../lib/output.js'
import { exec as execIn, homePath } from '../build/native.mjs'
import { runNativeConsole } from '../bundle/console.mjs'
import { iosDevices, isLegacyDevice } from './devices.mjs'

const cwd = process.cwd()
const BUILDER = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'build',
    'ios',
    'build.mjs',
)
const CRASH_REPORTS_DIR = path.join(homedir(), 'Library/Logs/DiagnosticReports')
const CRASH_REPORT_WAIT = 30000
// macOS saves at most this many crash reports of an app in CRASH_REPORTS_DIR, and none more until
// some go ("not saved because the limit of 25 logs has been reached").
const CRASH_REPORT_LIMIT = 25
// A device writes the crash report of an app within a moment of the crash; an app that closed
// without one has none, so it is looked for this long.
const DEVICE_CRASH_REPORT_WAIT = 5000
const USAGE =
    'Usage: node commands/run/ios.mjs --device <udid> --target simulator|device [--team <id> | --app <.app|.ipa>] [--config <file>] [--timeout <seconds>] [--exit-on-error]'

// Tools run in the project root.
const exec = (command, args, options) => execIn(command, args, { cwd, ...options })

async function runOnSimulator(device, app_path, bundle_id, console_options) {
    if (!device.booted) {
        await step(`Booting ${device.name}`, () =>
            exec('xcrun', ['simctl', 'boot', device.udid], { announce: true }),
        )
    }
    await exec('open', ['-a', 'Simulator'])
    await step(`Installing on ${device.name}`, () =>
        exec('xcrun', ['simctl', 'install', device.udid, app_path], { announce: true }),
    )
    const executable = await appExecutable(app_path)
    const launched_at = Date.now()
    return launch(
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
        {
            ...console_options,
            crashed: () => simulatorCrash(device, bundle_id, executable, launched_at),
        },
    )
}

// The log event of the crash of an app that closed by itself on the simulator, or undefined when it
// did not crash. Its launchd logs the signal that ended it as it exits; a SIGKILL is a close, from
// the app switcher or the system. Its crash report, with the exception and the thread, takes some
// seconds more, unless macOS has as many of the app as it keeps, whose names are those of its
// executable: <executable>-<date>.ips.
async function simulatorCrash(device, bundle_id, executable, launched_at) {
    const exits = await exec('xcrun', [
        'simctl',
        'spawn',
        device.udid,
        'log',
        'show',
        '--last',
        `${Math.ceil((Date.now() - launched_at) / 1000)}s`,
        '--style',
        'compact',
        '--predicate',
        'process == "launchd_sim" AND eventMessage BEGINSWITH "exited due to"',
    ])
    // The line has the job of the app in front of the message: [user/…/UIKitApplication:<bundle id>[…] [<pid>]:]
    const exit = exits.split('\n').findLast((line) => line.includes(`UIKitApplication:${bundle_id}[`))
    const [, pid, signal] = /\[(\d+)\]:\] exited due to (SIG\w+)/.exec(exit) ?? []
    if (!signal || signal === 'SIGKILL') return undefined
    const saved = readdirSync(CRASH_REPORTS_DIR).filter(
        (name) => name.startsWith(`${executable}-`) && name.endsWith('.ips'),
    ).length
    if (saved >= CRASH_REPORT_LIMIT) {
        return {
            time: Date.now(),
            level: 'error',
            origin: 'native',
            text: `The app crashed: ${signal}. macOS saved no crash report, since it keeps ${CRASH_REPORT_LIMIT} of each app: delete those of ${executable} in ${homePath(CRASH_REPORTS_DIR)} to have them again.`,
        }
    }
    const report = await step('Reading the crash report', () => crashReport(Number(pid), launched_at))
    if (!report) {
        return { time: Date.now(), level: 'error', origin: 'native', text: `The app crashed: ${signal}.` }
    }
    return crashEvent(report)
}

// The log event of a crash from its crash report, { file, body }: the exception, the thread and its
// frames.
function crashEvent({ file, body }) {
    const { exception, faultingThread, threads, usedImages } = body
    const thread = threads[faultingThread]
    return {
        time: Date.now(),
        level: 'error',
        origin: 'native',
        text: `The app crashed: ${exception.type} (${exception.signal})${exception.subtype ? `, ${exception.subtype}` : ''}, on thread ${thread.name ?? thread.queue ?? faultingThread}. Crash report: ${homePath(file)}`,
        stack: thread.frames.map((frame) => ({
            function:
                frame.symbol ??
                `${usedImages[frame.imageIndex].name} + 0x${frame.imageOffset.toString(16)}`,
            native: true,
        })),
    }
}

// The crash report of the process pid, which macOS writes to DiagnosticReports some seconds after the
// crash, as { file, body }; undefined when it is not there within CRASH_REPORT_WAIT. It writes it
// into a hidden file first, .<name>, which it then renames.
async function crashReport(pid, since) {
    const deadline = Date.now() + CRASH_REPORT_WAIT
    while (Date.now() < deadline) {
        for (const name of readdirSync(CRASH_REPORTS_DIR)) {
            const file = path.join(CRASH_REPORTS_DIR, name)
            if (name.startsWith('.') || !name.endsWith('.ips') || statSync(file).mtimeMs < since) continue
            const body = await readCrashReport(file)
            if (body.pid === pid) return { file, body }
        }
        await new Promise((done) => setTimeout(done, 500))
    }
    return undefined
}

// The body of a crash report, after its header: each is a line of JSON.
async function readCrashReport(file) {
    return JSON.parse((await readFile(file, 'utf8')).split('\n').slice(1).join('\n'))
}

// The log event of the crash of an app that closed by itself on the device, or undefined when it
// did not crash: the crash report that the device wrote since the launch, which is not among those
// it had before, copied next to the app.
async function deviceCrash(device, executable, reports_before, report_dir) {
    const name = await step('Looking for a crash report', async () => {
        const deadline = Date.now() + DEVICE_CRASH_REPORT_WAIT
        do {
            const found = (await deviceCrashReports(device, executable)).find(
                (report) => !reports_before.includes(report),
            )
            if (found) return found
            await new Promise((done) => setTimeout(done, 1000))
        } while (Date.now() < deadline)
        return undefined
    })
    if (!name) return undefined
    const file = path.join(report_dir, name)
    await exec('xcrun', [
        'devicectl',
        'device',
        'copy',
        'from',
        '--device',
        device.udid,
        '--domain-type',
        'systemCrashLogs',
        '--source',
        name,
        '--destination',
        file,
    ])
    return crashEvent({ file, body: await readCrashReport(file) })
}

// The names of the crash reports of the app on the device, which are those of its executable:
// <executable>-<date>.ips.
async function deviceCrashReports(device, executable) {
    const { files } = await devicectl([
        'device',
        'info',
        'files',
        '--device',
        device.udid,
        '--domain-type',
        'systemCrashLogs',
    ])
    return files
        .map((file) => file.name)
        .filter((name) => name.startsWith(`${executable}-`) && name.endsWith('.ips'))
}

// The result of a devicectl command, which writes its JSON only to a file.
async function devicectl(args) {
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-devicectl-'))
    const json_path = path.join(work_dir, 'output.json')
    try {
        await exec('xcrun', ['devicectl', ...args, '--json-output', json_path])
        return JSON.parse(await readFile(json_path, 'utf8')).result
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}

// Whether the device is locked: it does not open apps then.
async function isLocked(device) {
    const result = await devicectl(['device', 'info', 'lockState', '--device', device.udid])
    return result.passcodeRequired === true
}

// Waits, as a step, until the device is unlocked, checking each second. While it unlocks, devicectl
// fails to reach it for a moment ("Could not allocate a resource"), which counts as locked.
async function waitUntilUnlocked(device) {
    if (!(await isLocked(device))) return
    await step(`Unlock ${device.name} to launch the app`, async () => {
        while (await isLocked(device).catch(() => true)) await new Promise((done) => setTimeout(done, 1000))
    })
}

// iOS does not open an app signed by a developer the device does not trust yet: the first time,
// with a free account or a new certificate, it has to be trusted on the device.
function untrustedHint(stderr) {
    if (!/not been explicitly trusted|untrusted developer|invalid code signature/i.test(stderr)) {
        return undefined
    }
    return 'Trust the developer on the device, in Settings → General → VPN & Device Management, and run it again.'
}

// The name of the executable of the app, which its process and its crash reports have.
function appExecutable(app_path) {
    return exec('plutil', ['-extract', 'CFBundleExecutable', 'raw', path.join(app_path, 'Info.plist')])
}

async function runOnDevice(device, app_path, bundle_id, console_options) {
    await step(`Installing on ${device.name}`, () =>
        exec('xcrun', ['devicectl', 'device', 'install', 'app', '--device', device.udid, app_path], {
            announce: true,
        }),
    )
    await waitUntilUnlocked(device)
    const executable = await appExecutable(app_path)
    const reports_before = await deviceCrashReports(device, executable)
    return launch(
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
        {
            ...console_options,
            failureHint: untrustedHint,
            crashed: () => deviceCrash(device, executable, reports_before, path.dirname(app_path)),
        },
    )
}

// A device with iOS 16 or older, which ios-deploy installs the app on and launches it in lldb. Its
// output has that of the app once lldb ran its last command, autoexit, which ends lldb once the
// app exits, or stops, as it does when it crashes or iOS kills it, after PROCESS_STOPPED and a
// backtrace of the thread that stopped. lldb holds the output back while it writes to a pipe, so
// it runs in a terminal of its own (see runNativeConsole).
async function runOnLegacyDevice(device, app_path, bundle_id, console_options) {
    const ios_deploy = ['--id', device.udid, '--bundle', app_path]
    await step(`Installing on ${device.name}`, () =>
        exec('ios-deploy', ios_deploy, { announce: true }),
    )
    // starting until the app launched, running, then ended, or stopped with the lines of the stop.
    let state = 'starting'
    const stop = []
    return launch(
        'ios-deploy',
        [...ios_deploy, '--noinstall', '--noninteractive', '--envs', 'UNO_CDP=true'],
        {},
        bundle_id,
        {
            ...console_options,
            terminal: true,
            failed: () => state === 'starting',
            failureHint: (stderr) =>
                /locked/i.test(stderr)
                    ? `Unlock ${device.name} and run it again.`
                    : untrustedHint(stderr),
            appLine: (line) => {
                if (state === 'running') {
                    if (line === 'PROCESS_EXITED') state = 'ended'
                    else if (/^PROCESS_(STOPPED|CRASHED)$/.test(line)) state = 'stopped'
                    else return line
                } else if (state === 'stopped') {
                    stop.push(line)
                } else if (state === 'starting' && /^\(lldb\)\s+autoexit$/.test(line.trim())) {
                    state = 'running'
                }
                return undefined
            },
            crashed: async () => (state === 'stopped' ? lldbCrash(stop) : undefined),
        },
    )
}

// The log event of the crash of an app that stopped in lldb, from the thread that stopped and its
// frames, as lldb writes them: "thread #1: tid = …, queue = '…', stop reason = …", then
// "frame #0: 0x… <image>`<symbol> + <offset>". A stop for SIGKILL is a close, from the app
// switcher or the system, or ios-deploy, and not a crash.
function lldbCrash([thread = '', ...frames]) {
    const reason = /stop reason = (.*)$/.exec(thread)?.[1] ?? 'unknown'
    if (reason === 'signal SIGKILL') return undefined
    const name = /(?:name|queue) = '([^']*)'/.exec(thread)?.[1] ?? /thread (#\d+)/.exec(thread)?.[1]
    return {
        time: Date.now(),
        level: 'error',
        origin: 'native',
        text: `The app crashed: ${reason}${name ? `, on thread ${name}` : ''}.`,
        stack: frames
            .map((line) => /frame #\d+: 0x[0-9a-f]+ (.*)$/.exec(line)?.[1])
            .filter(Boolean)
            .map((frame) => ({ function: frame, native: true })),
    }
}

// Resolves once the app closed, as runNativeConsole does.
// The platforms an app is built for, as its Info.plist says, iPhoneOS or iPhoneSimulator, in lower case.
async function builtFor(app_path) {
    try {
        const platforms = JSON.parse(
            await exec('plutil', ['-extract', 'CFBundleSupportedPlatforms', 'json', '-o', '-', path.join(app_path, 'Info.plist')]),
        )
        return platforms.map((platform) => platform.toLowerCase())
    } catch {
        return []
    }
}

function launch(command, args, env, bundle_id, options) {
    emit('info', { text: `Launching ${bundle_id}` })
    emitExec(command, args)
    return runNativeConsole(cwd, command, args, { ...process.env, ...env }, options)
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
                app: { type: 'string' },
                config: { type: 'string', default: 'uno.config.json' },
                timeout: { type: 'string' },
                'exit-on-error': { type: 'boolean', default: false },
            },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    if (process.platform !== 'darwin') {
        fail('Running on iOS requires macOS with Xcode.', { code: 'unsupported' })
    }
    const device = iosDevices().find((candidate) => candidate.udid === options.device)
    if (!device) {
        fail(`There is no iOS simulator or connected device ${options.device}.`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'device',
            value: options.device,
            hint: 'uno devices --platform ios lists them.',
        })
    }

    const { device: _device, app, timeout, 'exit-on-error': exitOnError, ...build_options } = options
    let app_path
    // The .ipa of --app is unzipped here, and goes once the app closes.
    let unzipped
    if (app) {
        if (!existsSync(app)) fail(`There is no app ${app}.`, { code: 'invalid_arg', exitCode: 2, arg: 'app', value: app })
        if (app.endsWith('.ipa')) {
            unzipped = await mkdtemp(path.join(tmpdir(), 'uno-ipa-'))
            app_path = await step(`Unpacking ${path.basename(app)}`, () => unpackIpa(app, unzipped))
        } else {
            app_path = path.resolve(app)
        }
    } else {
        // The build has its own steps, and its result is the app. It gets the device or the simulator
        // too, which it builds for only, into run/ios, and a device Xcode registers in the team.
        build_options.device = device.udid
        const build_args = Object.entries(build_options)
            .filter(([, value]) => value !== undefined && value !== '')
            .flatMap(([name, value]) => [`--${name}`, value])
        // The app the build made, which its result names: it goes apart, into run/ios/device or
        // run/ios/simulator, with only what that device needs (see build/ios/build.mjs). Its bundle id is
        // the one Xcode wrote into its Info.plist, from the project.
        const built = await forward(BUILDER, build_args, {
            cwd,
            title: 'Building for iOS',
            failure: 'The iOS build failed.',
        })
        app_path = built?.app
        if (!app_path || !existsSync(app_path)) {
            fail('The build did not leave an app.', { code: 'build_failed' })
        }
    }
    try {
        return await runApp(device, app ?? app_path, app_path, { timeout, exitOnError })
    } finally {
        if (unzipped) await rm(unzipped, { recursive: true, force: true })
    }
}

// The app of an .ipa, Payload/<App>.app, unzipped into dir.
async function unpackIpa(ipa, dir) {
    await exec('ditto', ['-x', '-k', ipa, dir], { announce: true })
    const payload = path.join(dir, 'Payload')
    const app = existsSync(payload) && readdirSync(payload).find((file) => file.endsWith('.app'))
    if (!app) fail(`${ipa} has no app in Payload/.`, { code: 'invalid_arg', exitCode: 2, arg: 'app', value: ipa })
    return path.join(payload, app)
}

// Installs the app of app_path on the device and runs it. shown is what the result names as the app:
// the .ipa it came from, if it did.
async function runApp(device, shown, app_path, { timeout, exitOnError }) {
    const bundle_id = await exec('plutil', [
        '-extract',
        'CFBundleIdentifier',
        'raw',
        path.join(app_path, 'Info.plist'),
    ])

    const console_options = { timeout: timeout ? Number(timeout) : undefined, exitOnError }
    // An app for devices does not run on a simulator, nor one for the simulator on a device.
    const platforms = await builtFor(app_path)
    const wanted = device.kind === 'simulator' ? 'iphonesimulator' : 'iphoneos'
    if (platforms.length > 0 && !platforms.includes(wanted)) {
        fail(
            `${path.basename(shown)} is built for ${wanted === 'iphoneos' ? 'the simulator' : 'devices'}: it does not run on ${device.name}.`,
            { code: 'not_installable' },
        )
    }
    const runOn =
        device.kind === 'simulator'
            ? runOnSimulator
            : isLegacyDevice(device)
              ? runOnLegacyDevice
              : runOnDevice
    const ran = await runOn(device, app_path, bundle_id, console_options)
    return {
        platform: 'ios',
        device: { udid: device.udid, name: device.name, kind: device.kind },
        app: path.resolve(shown),
        bundleId: bundle_id,
        ...ran,
    }
}

run(main)
