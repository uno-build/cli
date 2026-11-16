// Lists the devices an app can run on, to pass one to "uno run --device": for iOS the available
// simulators and the iPhones and iPads that are connected, and for Android the emulators, running
// or not, and the devices that adb sees. Its result is { devices }, each one as
// { platform, udid, name, kind, os, booted }, and for iOS also its type, iPhone or iPad. udid is
// what --device takes; its name works too.
//
// Usage: uno devices [ios|android|all]
import { defineArgs, firstAsFlag, parseFlags, resolveArgs, run } from '../lib/args.js'
import { devicesOf } from './run/devices.mjs'

const ARGS = defineArgs({
    platform: {
        description: 'Which platform should we list the devices of?',
        options: [
            { value: 'all', hint: '(iOS and Android)' },
            { value: 'ios', label: 'iOS' },
            { value: 'android', label: 'Android' },
        ],
        default: 'all',
    },
})

function main() {
    const args = resolveArgs(
        ARGS,
        parseFlags(ARGS, {
            description:
                'Lists the simulators, emulators and devices that "uno run --device" takes.',
            argv: firstAsFlag(process.argv.slice(2), 'platform'),
        }),
    )
    const platforms = args.platform === 'all' ? ['ios', 'android'] : [args.platform]
    // simctl and devicectl are on macOS only.
    const listed = platforms.filter(
        (platform) => platform !== 'ios' || process.platform === 'darwin',
    )
    return {
        devices: listed.flatMap((platform) =>
            devicesOf(platform).map((device) => ({ platform, ...device })),
        ),
    }
}

run(main)
