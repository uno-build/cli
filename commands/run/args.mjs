// The questions of uno run: the platform, and for iOS where it runs, a simulator or a connected
// iPhone or iPad, which says what to build for, and for a device also the team of Xcode that
// signs it. commands/run.js asks them on the command line, and the TUI in a dialog of its own,
// so both ask the same.
import { defineArgs, fail } from '../../lib/args.js'
import { CONFIG_ARG, teamArg } from '../build/ios/args.mjs'
import { iosDevices } from './devices.mjs'

// Looked up once: they are asked, checked and passed on. Looking them up takes about a second,
// so a caller that cannot block, like the TUI, finds them elsewhere and hands them over with
// setIosDevices before asking.
let devices
export function setIosDevices(list) {
    devices = list
}

export function iosDeviceList() {
    devices ??= iosDevices()
    if (devices.length === 0) {
        fail(
            'There is no iOS simulator, nor a connected iPhone or iPad. Add a simulator in Xcode → Settings → Components.',
        )
    }
    return devices
}

// The device given, by its UDID, which the question answers with, or by its name.
export function findDevice(given) {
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
