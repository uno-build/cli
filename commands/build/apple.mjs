import { existsSync } from 'node:fs'
import { cp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fail } from '../../lib/output.js'
import { ensureRuntime, exec } from './native.mjs'

// The path of uno.xcframework of the release given, in the cache of ~/.uno/runtime.
export function ensureFramework(version, platform) {
    return ensureRuntime({
        version,
        platform,
        asset: `uno-${platform}.xcframework.zip`,
        name: 'uno.xcframework',
        label: 'uno.xcframework',
        unzip: (zip_path, dir) => exec('ditto', ['-x', '-k', zip_path, dir], { announce: true }),
    })
}

// The version of the app, CFBundleShortVersionString, from the version of uno.config.json, which
// is where it is changed. Without one, the app keeps MARKETING_VERSION of the Xcode project. Apple
// takes up to three numbers separated by periods, so a semver with a prerelease or a build, like
// 1.0.0-beta.1, fails instead of reaching the App Store as something else.
export function appVersion(uno_config) {
    const { version } = uno_config
    if (version === undefined) return undefined
    if (typeof version !== 'string' || !/^\d+(\.\d+){0,2}$/.test(version)) {
        fail(
            `The \`version\` of uno.config.json must be up to three numbers separated by periods for Apple platforms, like 1.2.3: ${version}`,
            { code: 'invalid_config' },
        )
    }
    return version
}

// The name of the app under its icon, CFBundleDisplayName, from the title of uno.config.json, which
// is where it is changed. Without one, the app keeps CFBundleName, the name it was created with.
export function appName(uno_config) {
    const { title } = uno_config
    if (title === undefined) return undefined
    if (typeof title !== 'string' || title.trim() === '') {
        fail('The `title` of uno.config.json must be a non-empty string.', { code: 'invalid_config' })
    }
    return title
}

export async function copyResources(root, { config_path, uno_config, bundle_path, app_path }) {
    // The runtime reads it as uno.config.json, whatever the name of the file given with --config.
    await cp(path.resolve(root, config_path), path.join(app_path, 'uno.config.json'))
    // A project without its assets folder yet builds without one.
    const assets_path =
        typeof uno_config.assets === 'string' && uno_config.assets.length > 0
            ? path.resolve(root, uno_config.assets)
            : undefined
    await rm(path.join(app_path, 'assets'), { recursive: true, force: true })
    if (assets_path && existsSync(assets_path)) {
        await cp(assets_path, path.join(app_path, 'assets'), { recursive: true })
    }
    await mkdir(path.dirname(path.join(app_path, bundle_path)), { recursive: true })
    await cp(path.join(root, bundle_path), path.join(app_path, bundle_path))
}
