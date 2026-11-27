// What an .ipa says of itself, for upload.mjs and uno upload: the bundle id, the version and the build number of its
// Info.plist, and the distribution and the team of the provisioning profile it is signed with. It is a module, not a
// script. It runs on macOS only, whose unzip, plutil and security read it.
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fail } from '../../../lib/output.js'
import { profileInfo } from '../../build/ios/sign.mjs'
import { exec } from '../../build/ios/xcode.mjs'

// A file of the app in the .ipa, Payload/<App>.app/<name>, as a Buffer.
async function appFile(ipa, name) {
    const listing = await exec('unzip', ['-Z1', ipa]).catch(() =>
        fail(`${path.basename(ipa)} is not an .ipa: it does not unzip.`, { code: 'invalid_ipa' }),
    )
    const app = listing.split('\n').find((entry) => /^Payload\/[^/]+\.app\/$/.test(entry))
    if (!app) fail(`${path.basename(ipa)} has no app in Payload/.`, { code: 'invalid_ipa' })
    // null when it is not there.
    return new Promise((resolve, reject) => {
        const child = spawn('unzip', ['-p', ipa, `${app}${name}`], { stdio: ['ignore', 'pipe', 'ignore'] })
        const chunks = []
        child.stdout.on('data', (chunk) => chunks.push(chunk))
        child.on('error', reject)
        child.on('close', (code) => resolve(code === 0 ? Buffer.concat(chunks) : null))
    })
}

// { bundleId, version, buildNumber, distribution, team } of an .ipa; distribution and team are null when it has no
// provisioning profile, as one not signed for a device.
export async function ipaInfo(ipa) {
    const work_dir = await mkdtemp(path.join(tmpdir(), 'uno-ipa-'))
    try {
        const plist = await appFile(ipa, 'Info.plist')
        if (!plist) fail(`${path.basename(ipa)} has no Info.plist.`, { code: 'invalid_ipa' })
        const plist_path = path.join(work_dir, 'Info.plist')
        await writeFile(plist_path, plist)
        const value = (key) => exec('plutil', ['-extract', key, 'raw', '-o', '-', plist_path])
        const info = {
            bundleId: await value('CFBundleIdentifier'),
            version: await value('CFBundleShortVersionString'),
            buildNumber: await value('CFBundleVersion'),
            distribution: null,
            team: null,
        }
        const profile = await appFile(ipa, 'embedded.mobileprovision')
        if (profile) {
            const profile_path = path.join(work_dir, 'embedded.mobileprovision')
            await writeFile(profile_path, profile)
            const { type, team } = await profileInfo(profile_path)
            Object.assign(info, { distribution: type, team })
        }
        return info
    } finally {
        await rm(work_dir, { recursive: true, force: true })
    }
}
