// What the native builds share, those of build/ios and build/android: the native bundle of the app, which they package,
// and the runtime of the version of @uno.build/runtime in the project, which they download from its release into the
// cache of ~/.uno/runtime.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fail } from '../../lib/args.js'
import { spinner } from '../../lib/spinner.js'
import { badge, colorize, colors, row } from '../../lib/style.js'
import { hermesBytecodePath, resolveBundleArgs } from '../bundle/config.mjs'

const BUNDLER = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'bundle',
    'bundler.mjs',
)
const RELEASE_REPOSITORY = 'uno-build/runtime'

// Runs a tool and resolves with its stdout. It does not block, so the spinner of the step keeps
// turning, and its stderr is kept for the error instead of breaking the spinner line.
export function exec(command, args, { cwd = process.cwd() } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (data) => (stdout += data))
        child.stderr.on('data', (data) => (stderr += data))
        child.on('error', (error) =>
            reject(new Error(`Failed to run ${command}: ${error.message}`)),
        )
        child.on('close', (code) => {
            if (code === 0) return resolve(stdout.trim())
            const output = stderr.trim() ? `\n${stderr.trim()}` : ''
            reject(
                new Error(`${command} ${args.join(' ')} failed with exit code ${code}.${output}`),
            )
        })
    }).catch((error) => fail(error.message))
}

// A path under the home directory as ~/…, shorter to read.
export function homePath(file) {
    const home = homedir()
    return file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file
}

export function readRuntimeVersion(root) {
    const package_json_path = path.join(root, 'node_modules/@uno.build/runtime/package.json')
    if (!existsSync(package_json_path)) {
        fail('@uno.build/runtime is not installed. Run `npm install` first.')
    }
    return JSON.parse(readFileSync(package_json_path, 'utf8')).version
}

// The path, relative to the root, of the native bundle the app loads: the bytecode with Hermes.
export function nativeBundlePath(uno_config) {
    const bundle_args = resolveBundleArgs(uno_config, 'native')
    const bundle_path = bundle_args[bundle_args.indexOf('--output') + 1]
    return bundle_args[bundle_args.indexOf('--hermes') + 1] === 'true'
        ? hermesBytecodePath(bundle_path)
        : bundle_path
}

// The bundler prints its own rows, in the gutter of UNO_GUTTER, and a blank line after them.
// Returns nativeBundlePath.
export function bundleNative(root, uno_config) {
    const result = spawnSync(
        process.execPath,
        [BUNDLER, ...resolveBundleArgs(uno_config, 'native')],
        { cwd: root, stdio: 'inherit' },
    )
    if (result.status !== 0) fail('The native bundle failed.')
    return nativeBundlePath(uno_config)
}

// The path of the runtime of a platform in the release given, in the cache of
// ~/.uno/runtime/<version>/<platform>: `name`, which the zip `asset` of the release has and `unzip(zip, dir)` extracts.
// It downloads the zip into a temporary directory and moves the runtime into the cache at the end, so that an
// interrupted download never leaves a cache that looks complete.
// It prints a row like the ones of the bundles: the runtime badge with `label`, then where the runtime is.
export async function ensureRuntime({ version, platform, asset, name, label, unzip }) {
    const cache_dir = path.join(homedir(), '.uno/runtime', version, platform)
    const runtime_path = path.join(cache_dir, name)
    const location = (note) => row(colorize(`${homePath(runtime_path)}   (${note})`, colors.dim))

    console.log(badge('runtime', 'done', `${label} ${version}`))
    if (existsSync(runtime_path)) {
        console.log(`${location('cached')}\n`)
        return runtime_path
    }

    await spinner(`Downloading from ${RELEASE_REPOSITORY}`, downloadRuntime, {
        done: location('downloaded'),
    })
    console.log()
    return runtime_path

    async function downloadRuntime() {
        await mkdir(cache_dir, { recursive: true })
        const download_dir = await mkdtemp(path.join(cache_dir, '.download-'))

        try {
            // gh authenticates against the repository while its releases are not public.
            await exec('gh', [
                'release',
                'download',
                `v${version}`,
                '--repo',
                RELEASE_REPOSITORY,
                '--pattern',
                asset,
                '--pattern',
                `${asset}.sha256`,
                '--dir',
                download_dir,
            ])

            const zip_path = path.join(download_dir, asset)
            const [expected_hash] = (await readFile(`${zip_path}.sha256`, 'utf8')).split(/\s+/)
            const actual_hash = createHash('sha256')
                .update(await readFile(zip_path))
                .digest('hex')
            if (actual_hash !== expected_hash) {
                fail(
                    `${asset} does not match its checksum: expected ${expected_hash}, got ${actual_hash}.`,
                )
            }

            const unzip_dir = path.join(download_dir, 'unzip')
            await mkdir(unzip_dir)
            await unzip(zip_path, unzip_dir)
            const unzipped_path = path.join(unzip_dir, name)
            if (!existsSync(unzipped_path)) {
                fail(`${asset} does not contain ${name}.`)
            }

            await rename(unzipped_path, runtime_path)
        } finally {
            await rm(download_dir, { recursive: true, force: true })
        }
    }
}
