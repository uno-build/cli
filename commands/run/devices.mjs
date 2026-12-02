// The devices an app can run on. For iOS, the available simulators, from simctl, and the iPhones
// and iPads that are connected, by cable or on the local network, from devicectl, or from ios-deploy
// those with iOS 16 or older, which devicectl does not reach. For Android, the
// emulators and devices that adb sees, and the virtual devices of the SDK that are not running.
// Listed by uno devices, and used by uno run for the default device and by run/ios.mjs and
// run/android.mjs to find the one given.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { findAndroidSdk } from '../build/android/sdk.mjs'

export function devicesOf(platform) {
    return platform === 'ios' ? iosDevices() : androidDevices()
}

// Each one as { udid, name, kind, os, booted, type }: kind is simulator or device, os the
// version of iOS, booted whether a simulator is running, and type iPhone or iPad. Booted
// simulators first, then the other simulators by newest iOS, then the connected devices: uno run
// takes the first by default.
export function iosDevices() {
    const order = (device) => (device.kind === 'device' ? 2 : device.booted ? 0 : 1)
    const connected = connectedDevices()
    const legacy = legacyDevices().filter(
        (device) => !connected.some((other) => other.udid === device.udid),
    )
    return [...simulators(), ...connected, ...legacy].sort(
        (a, b) => order(a) - order(b) || compareVersions(b.os, a.os),
    )
}

function compareVersions(a, b) {
    const [x, y] = [a, b].map((version) => version.split('.').map(Number))
    for (let index = 0; index < Math.max(x.length, y.length); index++) {
        const difference = (x[index] ?? 0) - (y[index] ?? 0)
        if (difference !== 0) return difference
    }
    return 0
}

// simctl names each runtime like com.apple.CoreSimulator.SimRuntime.iOS-26-5.
function simulators() {
    const result = spawnSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
        encoding: 'utf8',
    })
    if (result.status !== 0) return []
    const found = []
    for (const [runtime, devices] of Object.entries(JSON.parse(result.stdout).devices)) {
        const match = /\.iOS-(\d+)-(\d+)$/.exec(runtime)
        if (!match) continue
        for (const device of devices) {
            found.push({
                udid: device.udid,
                name: device.name,
                kind: 'simulator',
                os: `${match[1]}.${match[2]}`,
                booted: device.state === 'Booted',
                type: device.name.startsWith('iPad') ? 'iPad' : 'iPhone',
            })
        }
    }
    return found
}

// devicectl lists the devices paired with this Mac, and the simulators too: only the physical
// ones it can reach now are kept. Their tunnel is connected only while something uses it and
// disconnected otherwise, which devicectl opens again on its own when it installs or launches;
// unavailable is the only state in which the Mac does not see the device. It only writes JSON to
// a file while it shows its table.
export function connectedDevices() {
    const work_dir = mkdtempSync(path.join(tmpdir(), 'uno-devices-'))
    const json_path = path.join(work_dir, 'devices.json')
    try {
        const result = spawnSync(
            'xcrun',
            ['devicectl', 'list', 'devices', '--json-output', json_path],
            { encoding: 'utf8' },
        )
        if (result.status !== 0) return []
        return JSON.parse(readFileSync(json_path, 'utf8'))
            .result.devices.filter(
                (device) =>
                    device.hardwareProperties?.reality === 'physical' &&
                    device.hardwareProperties?.platform === 'iOS' &&
                    device.connectionProperties?.tunnelState !== undefined &&
                    device.connectionProperties.tunnelState !== 'unavailable',
            )
            .map((device) => ({
                udid: device.hardwareProperties.udid,
                name: device.deviceProperties?.name ?? device.hardwareProperties.udid,
                kind: 'device',
                os: device.deviceProperties?.osVersionNumber ?? '',
                booted: false,
                type: device.hardwareProperties.deviceType,
            }))
    } catch {
        return []
    } finally {
        rmSync(work_dir, { recursive: true, force: true })
    }
}

// CoreDevice, and so devicectl, works with iOS 17 and later only: it lists an older device by its
// ECID, without its UDID, as one it cannot pair with. ios-deploy reaches them, through the
// MobileDevice of before, and run/ios.mjs installs and launches the app with it on them (see
// LEGACY_IOS). It waits a second for the devices to show up. Without it, they are not listed.
export const LEGACY_IOS = 17

export function isLegacyDevice(device) {
    return device.kind === 'device' && Number(device.os.split('.')[0]) < LEGACY_IOS
}

function legacyDevices() {
    const result = spawnSync('ios-deploy', ['--detect', '--timeout', '1', '--json'], {
        encoding: 'utf8',
    })
    if (result.error || !result.stdout) return []
    // Its JSON is a sequence of objects, one after another, without anything between them.
    let events
    try {
        events = JSON.parse(`[${result.stdout.replace(/}\s*{/g, '},{')}]`)
    } catch {
        return []
    }
    return events
        .filter((event) => event.Event === 'DeviceDetected' && event.Device)
        .map(({ Device: device }) => ({
            udid: device.DeviceIdentifier,
            name: device.DeviceName ?? device.DeviceIdentifier,
            kind: 'device',
            os: device.ProductVersion ?? '',
            booted: false,
            type: device.DeviceClass === 'iPad' ? 'iPad' : 'iPhone',
        }))
        .filter(isLegacyDevice)
}

// Each one as { udid, name, kind, os, booted }: udid is the serial of adb, or the name of the
// virtual device when it is not running, which run/android.mjs boots; kind is emulator or device,
// and os the version of Android of the running ones. The emulators first, the running ones before
// the others, then the devices: uno run takes the first by default.
export function androidDevices() {
    const sdk = findAndroidSdk()
    if (!sdk) return []
    const output = (command, args) => {
        const result = spawnSync(command, args, { encoding: 'utf8' })
        return result.status === 0 ? result.stdout.trim() : ''
    }
    const adb = path.join(sdk, 'platform-tools/adb')
    const running = output(adb, ['devices'])
        .split('\n')
        .map((line) => line.trim().split(/\s+/))
        .filter(([, state]) => state === 'device')
        .map(([serial]) => {
            const emulator = serial.startsWith('emulator-')
            const name = emulator
                ? output(adb, ['-s', serial, 'emu', 'avd', 'name']).split('\n')[0].trim()
                : output(adb, ['-s', serial, 'shell', 'getprop', 'ro.product.model'])
            return {
                udid: serial,
                name: name || serial,
                kind: emulator ? 'emulator' : 'device',
                os: output(adb, ['-s', serial, 'shell', 'getprop', 'ro.build.version.release']),
                booted: true,
            }
        })
    // The emulator may print notes of its own among the names, which have no spaces.
    const virtual = output(path.join(sdk, 'emulator/emulator'), ['-list-avds'])
        .split('\n')
        .map((line) => line.trim())
        .filter((name) => /^[\w.-]+$/.test(name) && !running.some((device) => device.name === name))
        .map((name) => ({ udid: name, name, kind: 'emulator', os: '', booted: false }))
    return [
        ...running.filter((device) => device.kind === 'emulator'),
        ...virtual,
        ...running.filter((device) => device.kind === 'device'),
    ]
}
