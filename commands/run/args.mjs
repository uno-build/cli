// The questions of uno run: the platform, and for iOS and Android where it runs. For iOS, a
// simulator or a connected iPhone or iPad, which says what to build for, and for a device also the
// team of Xcode that signs it. For Android, an emulator, running or not, or a connected device.
// commands/run.js takes them as flags, and the TUI asks them in a dialog of its own, so both take
// the same. With --build, a build of the history of the project (see lib/builds.js) installs and
// runs as it is, without building: its platform is the one of the build, and only the devices of the
// kind it takes are asked, a simulator for one built for the simulator, an iPhone or an iPad for an
// .ipa, and an emulator or a device for an .apk.
import { defineArgs, fail } from '../../lib/args.js'
import { findBuild, installTarget } from '../../lib/builds.js'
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

function foundDevices(platform) {
    devices[platform] ??= devicesOf(platform)
    return devices[platform]
}

export function deviceList(platform) {
    const list = foundDevices(platform)
    if (list.length === 0) fail(NO_DEVICES[platform])
    return list
}

// The device given, by its UDID, which the question answers with, or by its name.
export function findDevice(platform, given) {
    return deviceList(platform).find((device) => isDevice(device, given))
}

function isDevice(device, given) {
    return device.udid === given || device.name === given
}

// The platform of the device given, when --platform is not. Android goes first, whose devices are quicker to list.
function platformOf(given) {
    const platforms = ['android', 'ios']
    const platform = platforms.find((name) => foundDevices(name).some((device) => isDevice(device, given)))
    if (platform) return platform
    fail(`There is no device ${given}: uno devices lists the ones there are.`, {
        code: 'invalid_arg',
        exitCode: 2,
        arg: 'device',
        value: given,
        options: platforms.flatMap((name) =>
            foundDevices(name).map((device) => {
                const { value, label, hint } = deviceOption(name, device)
                return { value, label, hint }
            }),
        ),
    })
}

// Simulator, emulator or device, which for iOS says what to build for, the version of the system,
// and whether the simulator or the emulator is running; the name has the model.
function deviceHint(platform, device) {
    const os = platform === 'android' && device.os ? `Android ${device.os}` : device.os
    const running = device.booted && device.kind !== 'device'
    return `(${[device.kind, os, running && 'booted'].filter(Boolean).join(', ')})`
}

// A device as an option of the question of where it runs.
export function deviceOption(platform, device) {
    return { value: device.udid, label: device.name, hint: deviceHint(platform, device), aliases: [device.name] }
}

// The devices of a platform of the kinds given, like those that take a build; it fails without any.
export function devicesOfKinds(platform, kinds, what = 'the build') {
    const list = deviceList(platform).filter((device) => kinds.includes(device.kind))
    if (list.length === 0) fail(`There is no ${kinds.join(' nor ')} that takes ${what}.`, { code: 'no_device' })
    return list
}

const forDevice = (args) =>
    args.platform === 'ios' && findDevice('ios', args.device)?.kind === 'device'

// Where the build of --build installs (see installTarget), or undefined without one.
export function buildTarget(id) {
    if (!id) return undefined
    const build = findBuild(process.cwd(), id)
    if (!build) {
        fail(`There is no build ${id}: uno builds lists the ones there are.`, { code: 'not_found', arg: 'build', value: id })
    }
    if (build.status !== 'built') fail(`The build ${id} failed: it has nothing to install.`, { code: 'not_installable', arg: 'build', value: id })
    const target = installTarget(build)
    if (target.reason) fail(`The build ${id} does not install. ${target.reason}`, { code: 'not_installable', arg: 'build', value: id })
    return target
}

// The devices where it runs: those of the kind the build of --build takes, or else all of them.
function devicesFor(args) {
    const target = buildTarget(args.build)
    if (target && target.platform !== args.platform) platformMismatch(args)
    return target ? devicesOfKinds(args.platform, target.kinds, `the build ${args.build}`) : deviceList(args.platform)
}

// Fails as the build of --build is of another platform than --platform.
export function platformMismatch(args) {
    fail(`The build ${args.build} is of ${buildTarget(args.build).platform}, not of ${args.platform}.`, {
        code: 'arg_not_applicable',
        exitCode: 2,
        arg: 'platform',
    })
}

export const ARGS = defineArgs({
    // Before the platform, which it says.
    build: {
        description: 'Which build to install and run, by its id (uno builds lists them); without it, the app is built first',
        placeholder: '20261203-141205-ios',
        default: '',
        validate: (id) => !id || Boolean(buildTarget(id)),
        ask: false,
    },
    platform: {
        badge: 'platform',
        description: 'Which platform should we run?',
        options: [
            { value: 'web', label: 'Web' },
            { value: 'ios', label: 'iOS' },
            { value: 'android', label: 'Android' },
            { value: 'macos', label: 'macOS' },
        ],
        // The one of the build or of the device, when they are given.
        default: (args, given) =>
            buildTarget(args.build)?.platform ?? (given?.device ? platformOf(given.device) : 'web'),
    },
    device: {
        badge: 'device',
        description: 'Where should it run?',
        options: (args) => devicesFor(args).map((device) => deviceOption(args.platform, device)),
        default: (args) => devicesFor(args)[0].udid,
        when: (args) => args.platform === 'ios' || args.platform === 'android',
    },
    // A build of the history is signed already.
    team: teamArg((args) => !args.build && forDevice(args)),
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
