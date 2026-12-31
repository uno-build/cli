import { existsSync, readdirSync } from 'node:fs'
import { cp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { provisionalAppId, requireAppId } from '../../../lib/app-id.js'
import { projectBundleId } from '../../../lib/apple.js'
import { buildNumberOf } from '../../../lib/build-number.js'
import { fail, step } from '../../../lib/output.js'
import { slug } from '../../../lib/text.js'
import { appName, appVersion, copyResources, ensureFramework } from '../apple.mjs'
import { bundleNative, exec, nativeBundlePath, readRuntimeVersion } from '../native.mjs'
import { withMacIdentity } from './sign.mjs'

const TEMPLATE = fileURLToPath(new URL('../../../templates/base/platforms/macos/', import.meta.url))
const MINIMUM = '14.0'
const ICON_FILE = 'AppIcon.icns'

// Projects created before macOS support use the same host as a new project.
function hostFile(root, name) {
    const file = path.join(root, 'platforms/macos', name)
    return existsSync(file) ? file : path.join(TEMPLATE, name)
}

// main.mm and the other sources next to it, like the native modules of the project.
export function hostSources(root) {
    const dir = path.dirname(hostFile(root, 'main.mm'))
    return readdirSync(dir)
        .filter((name) => /\.(mm|cpp)$/.test(name))
        .map((name) => path.join(dir, name))
}

export function appIcon(root) {
    const mac = path.join(root, 'platforms/macos/icon.png')
    if (existsSync(mac)) return mac
    const ios = path.join(root, 'platforms/ios/Assets.xcassets/AppIcon.appiconset/icon-1024.png')
    return existsSync(ios) ? ios : path.join(TEMPLATE, 'icon.png')
}

export function requireMac() {
    if (process.platform !== 'darwin') fail('The macOS app requires a Mac with Xcode.', { code: 'unsupported_host' })
}

function checkWindow(window) {
    if (window === undefined) return
    if (!window || typeof window !== 'object' || Array.isArray(window))
        fail('window must be an object.', { code: 'invalid_config' })
    if (window.title !== undefined && typeof window.title !== 'string')
        fail('window.title must be a string.', { code: 'invalid_config' })
    for (const key of ['width', 'height']) {
        const value = window[key]
        if (value !== undefined && !(Number.isFinite(value) && value > 0))
            fail(`window.${key} must be a positive number.`, { code: 'invalid_config' })
    }
    if (window.fullscreen !== undefined && typeof window.fullscreen !== 'boolean')
        fail('window.fullscreen must be a boolean.', { code: 'invalid_config' })
}

export async function buildApp(root, uno_config, options, dir, local = false) {
    const title = appName(uno_config) ?? path.basename(root)
    const name = slug(title) || 'app'
    const version = appVersion(uno_config) ?? '1.0.0'
    const build_number = String(buildNumberOf(uno_config, options['build-number']) ?? 1)
    const bundle_id = projectBundleId(root) ?? provisionalAppId(title)
    const store = options.store_team
    if (store) requireAppId(bundle_id, 'A Mac App Store build')
    checkWindow(uno_config.window)
    const bundle_path = nativeBundlePath(uno_config)
    if (path.isAbsolute(bundle_path) || bundle_path.startsWith('../'))
        fail('The native bundle path must be relative to the project.', { code: 'invalid_config' })
    const runtime_version = readRuntimeVersion(root)
    await bundleNative(root, uno_config)
    const sdk = await ensureFramework(runtime_version, 'macos')
    const slice = path.join(sdk, 'macos-arm64_x86_64')
    const app = path.join(dir, `${name}.app`)
    const contents = path.join(app, 'Contents')
    const executable = path.join(contents, 'MacOS', name)
    const resources = path.join(contents, 'Resources')
    const embedded = path.join(contents, 'Frameworks/uno.framework')
    const debug = options.configuration === 'debug'
    const dsyms = []
    await step('Building the macOS app', async () => {
        if (local) await rm(app, { recursive: true, force: true })
        await mkdir(path.dirname(executable), { recursive: true })
        await mkdir(resources, { recursive: true })
        const archs = local ? [] : ['-arch', 'arm64', '-arch', 'x86_64']
        // With modules, which Objective-C++ needs both flags for, it links the Apple frameworks that the sources import.
        await exec('xcrun', [
            '--sdk', 'macosx', 'clang++', '-std=gnu++20', '-fobjc-arc', '-fmodules', '-fcxx-modules',
            `-mmacosx-version-min=${MINIMUM}`,
            ...archs, debug ? '-O0' : '-Os', debug ? '-g' : '-gline-tables-only',
            '-F', slice, '-I', path.join(slice, 'uno.framework/Headers'),
            '-framework', 'uno', '-framework', 'AppKit', '-framework', 'QuartzCore',
            '-Wl,-rpath,@executable_path/../Frameworks', ...hostSources(root), '-o', executable,
        ], { announce: true })
        const symbols = path.join(dir, `${name}.app.dSYM`)
        if (local) await rm(symbols, { recursive: true, force: true })
        await rename(`${executable}.dSYM`, symbols)
        dsyms.push(symbols)
        const runtime_symbols = path.join(slice, 'dSYMs/uno.framework.dSYM')
        if (!local && existsSync(runtime_symbols)) {
            const dest = path.join(dir, `${name}.uno.dSYM`)
            await cp(runtime_symbols, dest, { recursive: true })
            dsyms.push(dest)
        }
        await cp(path.join(slice, 'uno.framework'), embedded, {
            recursive: true,
            verbatimSymlinks: true,
            filter: (file) => !['Headers', 'Modules'].includes(path.basename(file)),
        })
        const plist = path.join(contents, 'Info.plist')
        await writeFile(plist, JSON.stringify({
            CFBundleExecutable: name,
            CFBundleIdentifier: bundle_id,
            CFBundleIconFile: ICON_FILE,
            CFBundleName: title,
            CFBundleDisplayName: title,
            CFBundlePackageType: 'APPL',
            CFBundleShortVersionString: version,
            CFBundleVersion: build_number,
            LSMinimumSystemVersion: MINIMUM,
            ...(store && { LSApplicationCategoryType: 'public.app-category.games' }),
            NSHighResolutionCapable: true,
        }))
        await exec('plutil', ['-convert', 'xml1', plist])
        await copyResources(root, { config_path: options.config, uno_config, bundle_path, app_path: resources })
        await exec('bash', [
            path.join(import.meta.dirname, 'icon.sh'),
            appIcon(root),
            path.join(resources, ICON_FILE),
        ])
    })
    await step('Signing the macOS app', async () => {
        const identity = store?.application.hash ?? options['developer-id']
        const certificate = store?.application.id ?? options.developer_certificate
        const flags = ['--force', '--sign', identity ?? '-']
        if (options['developer-id']) flags.push('--options', 'runtime', '--timestamp')
        let entitlements = hostFile(root, 'App.entitlements')
        if (store) {
            const file = path.join(dir, 'App.entitlements')
            await cp(entitlements, file)
            for (const key of ['com.apple.security.app-sandbox', 'com.apple.security.network.client'])
                await exec('plutil', ['-replace', key.replaceAll('.', '\\.'), '-bool', 'YES', file])
            entitlements = file
        }
        await withMacIdentity(certificate, async (keychain) => {
            if (keychain) flags.push('--keychain', keychain)
            await exec('codesign', [...flags, embedded])
            await exec('codesign', [...flags, '--entitlements', entitlements, app])
        })
        if (store) await rm(entitlements)
        // In addition to the pre-signing Keychain trust check, require Apple's Developer ID
        // chain and the selected team on the signed app before packaging it.
        const requirement = options.developer_team
            ? ['-R', '=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6]' +
                ' and certificate leaf[field.1.2.840.113635.100.6.1.13]' +
                ` and certificate leaf[subject.OU] = "${options.developer_team}"`]
            : []
        await exec('codesign', ['--verify', '--deep', '--strict', ...requirement, app])
    })
    return { app, version, buildNumber: build_number, dsyms }
}
