// Builds the app with build/android/build.mjs, installs it on the emulator or the device given, launches it and passes
// its console on as log events, until Ctrl+C closes the app, or --timeout, or with --exit-on-error its first error.
// "uno run --platform android" runs it through commands/run.js. Its result is { platform, device, apk, appId, ended, logs, errors }
// (see runNativeConsole).
//
// A virtual device that is not running boots while the app builds, apart from uno run, so it stays when the app
// closes. The app gets the extra uno.cdp, for which MainActivity sets UNO_CDP=true, so it sends its console and its
// errors as messages of the Chrome DevTools Protocol, which the log events have with their positions in the bundle mapped
// back to the sources. They come from logcat, with the tag uno, and the crashes of the app with the tag AndroidRuntime.
// When the app closes by itself, the tombstone of its crash, if it crashed, goes next to the APK, and its log event says
// what crashed where.
//
// With --apk, it installs that APK instead of building one, like a build of the history (see uno run --build), whose
// application id aapt2 of the build-tools of the SDK reads from it.
//
// Usage: node commands/run/android.mjs --device <serial|virtual device> [--apk <file>] [--config <file>]
//                                      [--timeout <seconds>] [--exit-on-error]
import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { emitExec, fail, forward, run, step } from '../../lib/output.js'
import { runNativeConsole } from '../bundle/console.mjs'
import { androidSdk } from '../build/android/sdk.mjs'
import { buildTools } from '../build/android/sign.mjs'
import { exec, homePath } from '../build/native.mjs'
import { androidDevices } from './devices.mjs'

const cwd = process.cwd()
const BUILDER = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'build',
    'android',
    'build.mjs',
)
const USAGE =
    'Usage: node commands/run/android.mjs --device <serial|virtual device> [--apk <file>] [--config <file>] [--timeout <seconds>] [--exit-on-error]'
// The output of Gradle that says which APK it built and its application id.
const OUTPUT_METADATA = 'platforms/android/app/build/outputs/apk/debug/output-metadata.json'
// The ABIs of the runtime, which the app has.
const ABIS = ['arm64-v8a', 'armeabi-v7a', 'x86_64']
// What adb waits for in a device that boots.
const BOOTED = 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done'

// Starts the emulator of the virtual device on the first port that no other one has, which gives its serial, and
// returns a function that waits until it has booted and resolves with that serial. It draws with the GPU of the computer,
// whatever the virtual device has: the automatic mode may pick a software renderer, too slow for the app.
async function startEmulator(sdk, adb, name) {
    const serials = (await exec(adb, ['devices'])).match(/^emulator-\d+/gm) ?? []
    let port = 5554
    while (serials.includes(`emulator-${port}`)) port += 2
    const serial = `emulator-${port}`
    const emulator = path.join(sdk, 'emulator/emulator')
    const emulator_args = ['-avd', name, '-port', String(port), '-gpu', 'host']
    const child = spawn(emulator, emulator_args, {
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
    })
    child.unref()
    const exited = new Promise((resolve) => {
        child.on('error', (error) => resolve(error.message))
        child.on('exit', (code) => resolve(`it exited with code ${code}`))
    })
    return () => {
        emitExec(emulator, emulator_args)
        return Promise.race([
            exec(adb, ['-s', serial, 'wait-for-device', 'shell', BOOTED], { announce: true }).then(() => serial),
            exited.then((reason) =>
                fail(`The emulator of ${name} did not boot: ${reason}.`, {
                    code: 'launch_failed',
                    hint: `Run "${emulator} -avd ${name} -gpu host" to see why. If it is the GPU, start it with -gpu auto and run the app on it.`,
                }),
            ),
        ])
    }
}

// The log event of the crash of the app whose process was pid, or undefined when it closed without one: its tombstone,
// which debuggerd writes to the crash buffer of logcat before the process ends, saved into report_dir. A tombstone is
// a block after a line of asterisks, with
//   pid: 1976, tid: 2006, name: uno.javascript  >>> com.mycompany.mygame <<<
//   signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x7c4a000000
//   backtrace:
//         #00 pc 00541bfe  /data/app/…/base.apk!libuno.so (offset 0x460000) (BuildId: …)
//         #01 pc 00000000000cc748  /apex/…/libc.so (__epoll_pwait+8) (BuildId: …)
// A library that the app loads from inside its APK has the APK in front, and where it is in the APK after it.
async function androidCrash(adb, serial, pid, report_dir) {
    const crashes = await exec(adb, ['-s', serial, 'logcat', '-d', '-b', 'crash', '-v', 'raw'])
    const tombstone = crashes
        .split(/^\*\*\* \*\*\* \*\*\*.*$/m)
        .findLast((block) => block.includes(`\npid: ${pid}, `))
    if (!tombstone) return undefined
    const file = path.join(report_dir, `tombstone-${pid}.txt`)
    await writeFile(file, tombstone.trim() + '\n')
    const thread = /^pid: \d+, tid: \d+, name: (.*?)  >>>/m.exec(tombstone)?.[1]
    const [, signal, code, address] =
        /^signal \d+ \((\w+)\), code -?\d+ \(([^)]*)\)(?:, fault addr (\S+))?/m.exec(tombstone) ?? []
    const frames = [
        ...tombstone.matchAll(
            /^\s+#\d+ pc ([0-9a-f]+)\s+(\S+(?: \(deleted\))?)(?: \(offset 0x[0-9a-f]+\))?(?: \((?!BuildId)(.+?)\))?(?: \(BuildId: \w+\))?$/gm,
        ),
    ]
    return {
        time: Date.now(),
        level: 'error',
        origin: 'native',
        text: `The app crashed: ${signal} (${code})${address && address !== '--------' ? `, fault addr ${address}` : ''}${thread ? `, on thread ${thread}` : ''}. Crash report: ${homePath(file)}`,
        stack: frames.map(([, pc, library, symbol]) => ({
            function: `${path.basename(library).split('!').pop()} ${symbol ?? `+ 0x${pc.replace(/^0+(?=.)/, '')}`}`,
            native: true,
        })),
    }
}

// The ABI of the runtime that the device runs, the first of the ones it supports. An emulator that is not running yet
// runs the one of this computer, the only one its virtual devices can have.
function deviceAbi(adb, device) {
    if (!device.booted) return process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64'
    const supported = spawnSync(
        adb,
        ['-s', device.udid, 'shell', 'getprop', 'ro.product.cpu.abilist'],
        { encoding: 'utf8' },
    ).stdout.trim()
    return (
        supported.split(',').find((abi) => ABIS.includes(abi)) ??
        fail(`${device.name} supports ${supported}, and the runtime is for ${ABIS.join(', ')}.`, {
            code: 'unsupported',
        })
    )
}

async function main() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                device: { type: 'string' },
                apk: { type: 'string' },
                config: { type: 'string', default: 'uno.config.json' },
                timeout: { type: 'string' },
                'exit-on-error': { type: 'boolean', default: false },
            },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    const sdk = androidSdk()
    const adb = path.join(sdk, 'platform-tools/adb')
    const device = androidDevices().find((candidate) => candidate.udid === options.device)
    if (!device) {
        fail(`There is no Android emulator or connected device ${options.device}.`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'device',
            value: options.device,
            hint: 'uno devices --platform android lists them.',
        })
    }
    const abi = deviceAbi(adb, device)
    const booted = device.booted ? undefined : await startEmulator(sdk, adb, device.name)

    let apk_path
    let app_id
    if (options.apk) {
        if (!existsSync(options.apk)) {
            fail(`There is no APK ${options.apk}.`, { code: 'invalid_arg', exitCode: 2, arg: 'apk', value: options.apk })
        }
        apk_path = path.resolve(options.apk)
        app_id = (await exec(path.join(buildTools(sdk), 'aapt2'), ['dump', 'packagename', apk_path])).trim()
    } else {
        // The build has its own steps, and its result is the APK.
        ;({ apk: apk_path } = await forward(BUILDER, ['--abi', abi, '--config', options.config], {
            cwd,
            failure: 'The Android build failed.',
        }))
        app_id = JSON.parse(readFileSync(path.join(cwd, OUTPUT_METADATA), 'utf8')).applicationId
    }

    const serial = booted ? await step(`Booting ${device.name}`, booted) : device.udid
    await step(`Installing on ${device.name}`, async () => {
        try {
            await exec(adb, ['-s', serial, 'install', '-r', apk_path], { announce: true })
        } catch (error) {
            // The app is there signed with another key, like a debug build of uno run under a release one: Android
            // takes no update of it, only the app again, without its data, which is not for uno to drop.
            if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE/.test(error.details?.output ?? '')) {
                error.message = `${device.name} has ${app_id} signed with another key, like a debug build: it takes no update of it.`
                error.code = 'signature_mismatch'
                error.details.hint = `Uninstall it first, which deletes its data: adb -s ${serial} uninstall ${app_id}`
            }
            throw error
        }
    })

    // logcat until the app closes, of its buffers main and crash, where the crashes go. It reads every process, and the
    // lines of the app are those with its pid, as brief writes them, I/uno     ( 5653): <message>, which go without it:
    // logcat --pid falls behind the log while other processes write much of it, as the device does as it boots, and
    // logd drops it ("read: unexpected EOF!").
    const logcat = 'logcat -v brief -s uno:V AndroidRuntime:E'
    const pid = await step(`Launching ${app_id}`, async () => {
        // The launcher activity that the APK declares, which the last line of resolve-activity names as package/class.
        const activity = (
            await exec(adb, [
                ...['-s', serial, 'shell', 'cmd', 'package', 'resolve-activity', '--brief'],
                ...['-a', 'android.intent.action.MAIN'],
                ...['-c', 'android.intent.category.LAUNCHER', app_id],
            ])
        )
            .split('\n')
            .pop()
        // am start says what went wrong in its output, and exits with 0.
        const started = await exec(
            adb,
            [...['-s', serial, 'shell', 'am', 'start', '-S', '-W'], ...['-n', activity, '--ez', 'uno.cdp', 'true']],
            { announce: true },
        )
        if (/^Error/m.test(started))
            fail(`${app_id} did not start.`, { code: 'launch_failed', output: started })
        const found = spawnSync(adb, ['-s', serial, 'shell', 'pidof', app_id], { encoding: 'utf8' })
            .stdout.trim()
            .split(' ')[0]
        if (!found) {
            fail(`${app_id} closed as it launched.`, {
                code: 'launch_failed',
                hint: 'adb logcat says why.',
            })
        }
        emitExec(adb, ['-s', serial, 'shell', logcat])
        return found
    })
    const log = `${logcat} & while [ -d /proc/${pid} ]; do sleep 1; done; kill $!`
    const appLine = (line) => {
        const [, line_pid, message] = /^\w\/[^(]*\(\s*(\d+)\): (.*?)\r?$/.exec(line) ?? []
        return line_pid === pid ? message : undefined
    }
    // Closing the app ends the loop of log, and so the console.
    const stop = () => spawnSync(adb, ['-s', serial, 'shell', 'am', 'force-stop', app_id])
    process.on('SIGINT', stop)
    const ran = await runNativeConsole(cwd, adb, ['-s', serial, 'shell', log], process.env, {
        stop,
        timeout: options.timeout ? Number(options.timeout) : undefined,
        exitOnError: options['exit-on-error'],
        crashed: () => androidCrash(adb, serial, pid, path.dirname(apk_path)),
        appLine,
    })
    return {
        platform: 'android',
        device: { udid: device.udid, name: device.name, kind: device.kind, serial },
        apk: apk_path,
        appId: app_id,
        ...ran,
    }
}

run(main)
