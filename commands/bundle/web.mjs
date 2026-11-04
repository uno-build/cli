import path from 'node:path'
import process from 'node:process'
import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { ansi, colorize, fail, formatBytes, loadJsonConfig } from './shared.mjs'

const CWD = process.cwd()
const ARGS = process.argv.slice(2)
const CONFIG_PATH = path.join(CWD, 'uno.config.json')
const PLATFORM_DIR = path.join(CWD, 'platforms', 'web')

function validateArgs() {
    if (ARGS.length > 0) {
        fail('Usage: node runtime/scripts/bundles/web.mjs')
    }
}

async function isDirectory(file_path) {
    return stat(file_path)
        .then((result) => result.isDirectory())
        .catch(() => false)
}

async function isFile(file_path) {
    return stat(file_path)
        .then((result) => result.isFile())
        .catch(() => false)
}

async function collectFiles(directory_path) {
    const files = []

    const entries = await readdir(directory_path, { withFileTypes: true })

    for (const entry of entries) {
        const entry_path = path.join(directory_path, entry.name)

        if (entry.isDirectory()) {
            files.push(...(await collectFiles(entry_path)))
            continue
        }

        if (!entry.isFile()) {
            continue
        }

        files.push(entry_path)
    }

    return files
}

async function copyDirectoryContents(source_dir, output_dir) {
    const entries = await readdir(source_dir, { withFileTypes: true })

    await mkdir(output_dir, { recursive: true })

    for (const entry of entries) {
        await cp(path.join(source_dir, entry.name), path.join(output_dir, entry.name), {
            recursive: true,
            force: true,
        })
    }
}

function resolveConfig() {
    const uno_config = loadJsonConfig(CWD, CONFIG_PATH, 'uno.config.json')
    const assets = uno_config.assets
    const dist = uno_config.dist
    const bundle_output = uno_config.bundles?.web?.output

    if (typeof assets !== 'string' || assets.length === 0) {
        fail('`uno.config.json` must define a non-empty string `assets`.')
    }

    if (typeof dist !== 'string' || dist.length === 0) {
        fail('`uno.config.json` must define a non-empty string `dist`.')
    }

    if (typeof bundle_output !== 'string' || bundle_output.length === 0) {
        fail('`uno.config.json` must define a non-empty string `bundles.web.output`.')
    }

    const dist_path = path.resolve(CWD, dist)

    return {
        assets_source_path: path.resolve(CWD, assets),
        bundle_source_path: path.resolve(dist_path, bundle_output),
        output_dir: path.join(dist_path, 'web'),
    }
}

async function createWebDistribution(assets_source_path, bundle_source_path, output_dir) {
    const source_map_path = `${bundle_source_path}.map`

    if (!(await isDirectory(PLATFORM_DIR))) {
        fail(`Web platform directory not found: ${path.relative(CWD, PLATFORM_DIR)}`)
    }

    if (!(await isDirectory(assets_source_path))) {
        fail(`Assets directory not found: ${path.relative(CWD, assets_source_path)}`)
    }

    if (!(await isFile(bundle_source_path))) {
        fail(`Web bundle not found: ${path.relative(CWD, bundle_source_path)}`)
    }

    if (!(await isFile(source_map_path))) {
        fail(`Web bundle source map not found: ${path.relative(CWD, source_map_path)}`)
    }

    const build_start = performance.now()
    const assets_output_path = path.join(output_dir, 'assets')
    const bundle_output_dir = path.join(output_dir, 'bundle')
    const bundle_output_path = path.join(bundle_output_dir, path.basename(bundle_source_path))
    const source_map_output_path = `${bundle_output_path}.map`

    await rm(output_dir, { recursive: true, force: true })
    await copyDirectoryContents(PLATFORM_DIR, output_dir)
    await copyDirectoryContents(assets_source_path, assets_output_path)
    await mkdir(bundle_output_dir, { recursive: true })
    await Promise.all([
        cp(bundle_source_path, bundle_output_path),
        cp(source_map_path, source_map_output_path),
    ])

    const files = await collectFiles(output_dir)
    const file_stats = await Promise.all(files.map((file_path) => stat(file_path)))

    return {
        assets_output_path,
        bundle_output_path,
        source_map_path,
        source_map_output_path,
        files,
        total_size: file_stats.reduce((total, file_stat) => total + file_stat.size, 0),
        elapsed_ms: performance.now() - build_start,
    }
}

async function main() {
    validateArgs()

    const { assets_source_path, bundle_source_path, output_dir } = resolveConfig()
    const {
        assets_output_path,
        bundle_output_path,
        source_map_path,
        source_map_output_path,
        files,
        total_size,
        elapsed_ms,
    } = await createWebDistribution(assets_source_path, bundle_source_path, output_dir)

    const copies = [
        [PLATFORM_DIR, output_dir],
        [assets_source_path, assets_output_path],
        [bundle_source_path, bundle_output_path],
        [source_map_path, source_map_output_path],
    ]

    console.log(`\n${colorize('=>', ansi.dim)}`)
    for (const [source_path, output_path] of copies) {
        console.log(
            `- ${colorize(path.relative(CWD, source_path), ansi.cyan)} ${colorize('=>', ansi.dim)} ${colorize(path.relative(CWD, output_path), ansi.green)}`,
        )
    }
    console.log(
        colorize(
            `${elapsed_ms.toFixed(1)}ms | ${formatBytes(total_size)} | ${files.length} files`,
            ansi.dim,
        ),
    )
}

await main()
