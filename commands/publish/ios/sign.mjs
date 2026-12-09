// Signs an iOS app for publishing and packs it into an .ipa: with the identity of a .p12, in a
// keychain of its own that is deleted at the end, and the provisioning profile given, whose
// entitlements it signs with. The build number and the version, when given, go into its
// Info.plist first, since the signature seals it: an unsigned app is built once and signed for
// each upload.
//
// It knows nothing of where the files come from: it takes every path, signs a copy of the app,
// leaves the app given as it was, and prints NDJSON (see lib/output.js), whose result event has
// what it made. It runs on macOS only, where codesign and keychains are.
//
// Usage: node commands/publish/ios/sign.mjs --app <App.app> --p12 <file.p12> --password <file>
//                                           --profile <file.mobileprovision> --output <App.ipa>
//                                           [--build-number <n>] [--version <x.y.z>]
//
// Its result:
//   {
//     "ipa": "<path>", "bundleId": "<bundle id>", "version": "<x.y.z>", "buildNumber": "<n>",
//     "team": "<team id>", "identity": "<SHA-1 of the certificate>",
//     "profile": { "name", "type" }
//   }
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { fail, run } from '../../../lib/output.js'
import { readProfile } from '../../build/ios/sign.mjs'
import { exec } from '../../build/ios/xcode.mjs'
import { withP12Identity } from '../../../lib/apple.js'

const USAGE =
    'Usage: node commands/publish/ios/sign.mjs --app <App.app> --p12 <file.p12> --password <file> --profile <file.mobileprovision> --output <App.ipa> [--build-number <n>] [--version <x.y.z>]'

function infoPlist(app_path, key) {
    return exec('plutil', ['-extract', key, 'raw', path.join(app_path, 'Info.plist')])
}

// The code an app embeds, which is signed before the app: the frameworks and libraries of its
// Frameworks folder.
function embeddedCode(app_path) {
    const frameworks_dir = path.join(app_path, 'Frameworks')
    if (!existsSync(frameworks_dir)) return []
    return readdirSync(frameworks_dir)
        .filter((file) => file.endsWith('.framework') || file.endsWith('.dylib'))
        .map((file) => path.join(frameworks_dir, file))
}

function parseOptions() {
    let options
    try {
        options = parseArgs({
            args: process.argv.slice(2),
            options: {
                app: { type: 'string' },
                p12: { type: 'string' },
                password: { type: 'string' },
                profile: { type: 'string' },
                output: { type: 'string' },
                'build-number': { type: 'string' },
                version: { type: 'string' },
            },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
    const required = ['app', 'p12', 'password', 'profile', 'output']
    const missing = required.filter((name) => !options[name])
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `--${name}`).join(', ')}.`, {
            code: 'missing_arg',
            exitCode: 2,
            arg: missing[0],
            hint: USAGE,
        })
    }
    for (const name of ['app', 'p12', 'password', 'profile']) {
        if (!existsSync(options[name])) {
            fail(`--${name} not found: ${options[name]}`, {
                code: 'invalid_arg',
                exitCode: 2,
                arg: name,
                value: options[name],
            })
        }
    }
    if (!statSync(options.app).isDirectory() || !options.app.replace(/\/$/, '').endsWith('.app')) {
        fail(`--app is not an .app: ${options.app}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'app',
            value: options.app,
        })
    }
    if (!options.output.endsWith('.ipa')) {
        fail(`--output is not an .ipa: ${options.output}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'output',
            value: options.output,
        })
    }
    // Apple takes up to three numbers separated by periods for both.
    for (const name of ['build-number', 'version']) {
        if (options[name] !== undefined && !/^\d+(\.\d+){0,2}$/.test(options[name])) {
            fail(`--${name} must be up to three numbers separated by periods: ${options[name]}`, {
                code: 'invalid_arg',
                exitCode: 2,
                arg: name,
                value: options[name],
            })
        }
    }
    return options
}

async function main() {
    const options = parseOptions()
    if (process.platform !== 'darwin') {
        fail('Signing an iOS app requires macOS.', { code: 'unsupported' })
    }
    const ipa_path = path.resolve(options.output)
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-ios-sign-'))
    try {
        // The .ipa is a zip of Payload/<App>.app, with the name of its executable, as Xcode names
        // it: the app given may have been renamed.
        const executable = await exec('plutil', [
            '-extract',
            'CFBundleExecutable',
            'raw',
            path.join(path.resolve(options.app), 'Info.plist'),
        ])
        const app_path = path.join(work_dir, 'Payload', `${executable}.app`)
        await mkdir(path.dirname(app_path))
        await cp(path.resolve(options.app), app_path, { recursive: true, verbatimSymlinks: true })

        const plist_path = path.join(app_path, 'Info.plist')
        if (options['build-number']) {
            await exec('plutil', [
                '-replace',
                'CFBundleVersion',
                '-string',
                options['build-number'],
                plist_path,
            ])
        }
        if (options.version) {
            await exec('plutil', [
                '-replace',
                'CFBundleShortVersionString',
                '-string',
                options.version,
                plist_path,
            ])
        }
        const bundle_id = await infoPlist(app_path, 'CFBundleIdentifier')

        // Checks the profile before signing: not expired, and for this bundle id.
        const profile_path = path.resolve(options.profile)
        const profile = await readProfile(profile_path, bundle_id, work_dir)
        await cp(profile_path, path.join(app_path, 'embedded.mobileprovision'))

        const password = readFileSync(options.password, 'utf8').trim()
        const identity = await withP12Identity(
            path.resolve(options.p12),
            password,
            async ({ keychain, identity }) => {
                if (!profile.certificates.has(identity)) {
                    fail(
                        `The provisioning profile ${profile.name} was not made with the certificate of ${options.p12}.`,
                        { code: 'signing_failed' },
                    )
                }
                const args = [
                    '--force',
                    '--sign',
                    identity,
                    '--keychain',
                    keychain,
                    '--timestamp=none',
                ]
                for (const code of embeddedCode(app_path)) {
                    await exec('codesign', [...args, code], { announce: true })
                }
                await exec(
                    'codesign',
                    [...args, '--entitlements', profile.entitlements_path, app_path],
                    { announce: true },
                )
                return identity
            },
        )
        await exec('codesign', ['--verify', '--deep', '--strict', app_path], { announce: true })

        await mkdir(path.dirname(ipa_path), { recursive: true })
        await rm(ipa_path, { force: true })
        await exec(
            'ditto',
            ['-c', '-k', '--norsrc', '--keepParent', path.dirname(app_path), ipa_path],
            { announce: true },
        )

        const result = {
            ipa: ipa_path,
            bundleId: bundle_id,
            version: await infoPlist(app_path, 'CFBundleShortVersionString'),
            buildNumber: await infoPlist(app_path, 'CFBundleVersion'),
            team: profile.team,
            identity,
            profile: { name: profile.name, type: profile.type },
        }
        return result
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}

run(main)
