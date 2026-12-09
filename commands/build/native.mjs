// What the native builds share, those of build/ios and build/android: the native bundle of the app, which they package,
// and the runtime of the version of @uno.build/runtime in the project, which they download from its release into the
// cache of ~/.uno/runtime.
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { CommandError, emit, emitExec, fail, forward, step } from '../../lib/output.js'
import { hermesBytecodePath, resolveBundleArgs } from '../bundle/config.mjs'

const BUNDLER = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'bundle',
    'bundler.mjs',
)
const RELEASE_REPOSITORY = 'uno-build/runtime'

// Runs a tool and resolves with its stdout, which it reads, so it prints nothing. When the tool
// fails, it fails with what the tool said on stderr as the output of the error.
export function exec(command, args, { cwd = process.cwd(), announce = false } = {}) {
    if (announce) emitExec(command, args)
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) =>
            reject(new CommandError(`Failed to run ${command}: ${error.message}`)),
        )
        child.on('close', (code) => {
            if (code === 0) return resolve(stdout.trim())
            reject(
                new CommandError(`${command} ${args.join(' ')} failed with exit code ${code}.`, {
                    ...(stderr.trim() ? { output: stderr.trim() } : {}),
                }),
            )
        })
    })
}

// A path under the home directory as ~/…, shorter to read.
export function homePath(file) {
    const home = homedir()
    return file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file
}

// The version of @uno.build/runtime installed in the project, whose runtime the native builds
// download: it is the one whose code the bundle takes, so the two always match. It must meet the
// range package.json declares, or node_modules is not what the project asks for, as with an
// npm link or an install that is out of date, and the build fails rather than use it unnoticed.
// A range that is not of versions, like file: or a git URL, is not checked.
export function readRuntimeVersion(root) {
    const package_json_path = path.join(root, 'node_modules/@uno.build/runtime/package.json')
    if (!existsSync(package_json_path)) {
        fail('@uno.build/runtime is not installed.', {
            code: 'not_installed',
            hint: 'Run `npm install` first.',
        })
    }
    const { version } = JSON.parse(readFileSync(package_json_path, 'utf8'))
    const range = declaredRange(root, '@uno.build/runtime')
    if (
        range !== undefined &&
        semver.validRange(range) &&
        !semver.satisfies(version, range, { includePrerelease: true })
    ) {
        fail(
            `@uno.build/runtime ${version} is installed, but package.json asks for ${range}.`,
            {
                code: 'runtime_version_mismatch',
                installed: version,
                range,
                hint: `Run \`npm install\` to install a version of ${range}, or change it in package.json. If @uno.build/runtime is linked with \`npm link\`, run \`npm unlink @uno.build/runtime\` first.`,
            },
        )
    }
    return version
}

// The range the package.json of the project declares for a package, in any of its dependencies.
function declaredRange(root, name) {
    const package_json_path = path.join(root, 'package.json')
    if (!existsSync(package_json_path)) return undefined
    const package_json = JSON.parse(readFileSync(package_json_path, 'utf8'))
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        const range = package_json[field]?.[name]
        if (typeof range === 'string') return range
    }
    return undefined
}

// The path, relative to the root, of the native bundle the app loads: the bytecode with Hermes.
export function nativeBundlePath(uno_config) {
    const bundle_args = resolveBundleArgs(uno_config, 'native')
    const bundle_path = bundle_args[bundle_args.indexOf('--output') + 1]
    return bundle_args[bundle_args.indexOf('--hermes') + 1] === 'true'
        ? hermesBytecodePath(bundle_path)
        : bundle_path
}

// Bundles the native code, with the steps of the bundler. Resolves to nativeBundlePath.
export async function bundleNative(root, uno_config) {
    await forward(BUNDLER, resolveBundleArgs(uno_config, 'native'), {
        cwd: root,
        failure: 'The native bundle failed.',
    })
    return nativeBundlePath(uno_config)
}

function releaseAssetUrl(version, asset) {
    return `https://github.com/${RELEASE_REPOSITORY}/releases/download/v${version}/${asset}`
}

async function fetchAsset(url) {
    let response
    try {
        response = await fetch(url)
    } catch (error) {
        fail(`Failed to download ${url}: ${error.message}`, { code: 'download_failed' })
    }
    if (!response.ok) {
        fail(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}.`, {
            code: 'download_failed',
        })
    }
    return response
}

// The path of the runtime of a platform in the release given, in the cache of
// ~/.uno/runtime/<version>/<platform>: `name`, which the zip `asset` of the release has and `unzip(zip, dir)` extracts.
// It downloads the zip into a temporary directory and moves the runtime into the cache at the end, so that an
// interrupted download never leaves a cache that looks complete.
// Both cache use and downloads run as a step, with the runtime path inside it.
export async function ensureRuntime({ version, platform, asset, name, label, unzip }) {
    const cache_dir = path.join(homedir(), '.uno/runtime', version, platform)
    const runtime_path = path.join(cache_dir, name)

    if (existsSync(runtime_path)) {
        await step(`Using ${label} ${version}`, async () => {
            emit('info', { text: homePath(runtime_path) })
        })
        return runtime_path
    }

    await step(`Downloading ${label} ${version} from ${RELEASE_REPOSITORY}`, async () => {
        await downloadRuntime()
        emit('info', { text: homePath(runtime_path) })
    })
    return runtime_path

    async function downloadRuntime() {
        await mkdir(cache_dir, { recursive: true })
        const download_dir = await mkdtemp(path.join(cache_dir, '.download-'))

        try {
            const checksum_response = await fetchAsset(releaseAssetUrl(version, `${asset}.sha256`))
            const [expected_hash] = (await checksum_response.text()).split(/\s+/)

            const zip_path = path.join(download_dir, asset)
            const asset_response = await fetchAsset(releaseAssetUrl(version, asset))
            await pipeline(Readable.fromWeb(asset_response.body), createWriteStream(zip_path))

            const actual_hash = createHash('sha256')
                .update(await readFile(zip_path))
                .digest('hex')
            if (actual_hash !== expected_hash) {
                fail(
                    `${asset} does not match its checksum: expected ${expected_hash}, got ${actual_hash}.`,
                    { code: 'download_failed' },
                )
            }

            const unzip_dir = path.join(download_dir, 'unzip')
            await mkdir(unzip_dir)
            await unzip(zip_path, unzip_dir)
            const unzipped_path = path.join(unzip_dir, name)
            if (!existsSync(unzipped_path)) {
                fail(`${asset} does not contain ${name}.`, { code: 'download_failed' })
            }

            await rename(unzipped_path, runtime_path)
        } finally {
            await rm(download_dir, { recursive: true, force: true })
        }
    }
}
