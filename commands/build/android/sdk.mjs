// Where the Android SDK is, whose tools build/android, run/android and doctor use: ANDROID_HOME, or where the
// command-line tools of each system install it by default, as Android Studio does.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fail } from '../../../lib/args.js'

const DEFAULT_SDK = {
    darwin: path.join(homedir(), 'Library/Android/sdk'),
    linux: path.join(homedir(), 'Android/Sdk'),
    win32: path.join(process.env.LOCALAPPDATA ?? '', 'Android/Sdk'),
}

// The SDK, or undefined when there is none.
export function findAndroidSdk() {
    const sdk =
        process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || DEFAULT_SDK[process.platform]
    return sdk && existsSync(sdk) ? sdk : undefined
}

export function androidSdk() {
    return (
        findAndroidSdk() ??
        fail('The Android SDK was not found.', {
            code: 'not_installed',
            hint: 'Install it with the command-line tools of Android and set ANDROID_HOME to it.',
        })
    )
}
