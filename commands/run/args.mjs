// The questions of uno run: the platform, and for iOS and Android where it runs. For iOS, a
// simulator or a connected iPhone or iPad, which says what to build for, and for a device also the
// team of Xcode that signs it. For Android, an emulator, running or not, or a connected device.
// commands/run.js takes them as flags, and the TUI asks them in a dialog of its own, so both take
// the same.
import { defineArgs, fail } from '../../lib/args.js'
import { CONFIG_ARG, teamArg } from '../build/ios/args.mjs'
import { devicesOf } from './devices.mjs'

const NO_DEVICES = {
    ios: 'There is no iOS simulator, nor a connected iPhone or iPad. Add a simulator in Xcode → Settings → Components.',
    android:
        'There is no Android emulator, nor a connected device. Add a virtual device with the avdmanager of the Android SDK, or connect a device with USB debugging on.',
}

// Looked up once for each platform: they are asked, checked and passed on. Looking them up takes
// about a second, so a caller that cannot block, like the TUI, finds them elsewhere and hands them
// over with setDevices before asking.
const devices = {}
export function setDevices(platform, list) {
    devices[platform] = list
}

export function deviceList(platform) {
    devices[platform] ??= devicesOf(platform)
    if (devices[platform].length === 0) fail(NO_DEVICES[platform])
    return devices[platform]
}

// The device given, by its UDID, which the question answers with, or by its name.
export function findDevice(platform, given) {
    return deviceList(platform).find((device) => device.udid === given || device.name === given)
}

// Simulator, emulator or device, which for iOS says what to build for, the version of the system,
// and whether the simulator or the emulator is running; the name has the model.
function deviceHint(platform, device) {
    const os = platform === 'android' && device.os ? `Android ${device.os}` : device.os
    const running = device.booted && device.kind !== 'device'
    return `(${[device.kind, os, running && 'booted'].filter(Boolean).join(', ')})`
}

const forDevice = (args) =>
    args.platform === 'ios' && findDevice('ios', args.device)?.kind === 'device'

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform should we run?',
        options: [
            { value: 'web', label: 'Web' },
            { value: 'ios', label: 'iOS' },
            { value: 'android', label: 'Android' },
        ],
        default: 'web',
    },
    device: {
        badge: 'device',
        description: 'Where should it run?',
        options: (args) =>
            deviceList(args.platform).map((device) => ({
                value: device.udid,
                label: device.name,
                hint: deviceHint(args.platform, device),
                aliases: [device.name],
            })),
        default: (args) => deviceList(args.platform)[0].udid,
        when: (args) => args.platform !== 'web',
    },
    team: teamArg(forDevice),
    config: CONFIG_ARG,
    // For an agent, which needs uno run to end: never asked, like the config.
    timeout: {
        description: 'Seconds after which the app closes and uno run ends; none by default',
        default: '',
        validate: (value) =>
            value === '' || /^\d+(\.\d+)?$/.test(value) || `Invalid timeout: ${value} (seconds)`,
        ask: false,
    },
    'exit-on-error': {
        description:
            'Close the app on its first error and end with it; on the web, on a bundle that fails',
        type: 'boolean',
        ask: false,
    },
})
