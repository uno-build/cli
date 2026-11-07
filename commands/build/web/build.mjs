// Builds the app for the web into <dist>/build/web: the page of platforms/web, the assets and the
// web bundle, in the folders the page and the code load them from, so that the folder is the
// whole site to serve. "uno build web" runs it, and passes its gutter in UNO_GUTTER.
//
// The bundle goes first, with the options of bundles.web in uno.config.json, so that the build is
// always of the code as it is. Its source map stays in <dist>/bundle, out of the site.
//
// Usage: node commands/build/web/build.mjs [--config <file>]
import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { fail, run } from '../../../lib/args.js'
import { success } from '../../../lib/style.js'
import { loadUnoConfig, resolveBundleArgs } from '../../bundle/config.mjs'

const cwd = process.cwd()
const USAGE = 'Usage: node commands/build/web/build.mjs [--config <file>]'
const SOURCES_DIR = path.join(cwd, 'platforms/web')
const BUNDLER = fileURLToPath(new URL('../../bundle/bundler.mjs', import.meta.url))
// The files macOS leaves in folders, which the site does not need.
const copyOptions = { recursive: true, filter: (from) => path.basename(from) !== '.DS_Store' }

// The bundler prints its own rows, in the gutter of UNO_GUTTER, and a blank line after them.
// Returns the path of the bundle, relative to the root.
function bundleWeb(uno_config) {
    const bundle_args = resolveBundleArgs(uno_config, 'web')
    const result = spawnSync(process.execPath, [BUNDLER, ...bundle_args], {
        cwd,
        stdio: 'inherit',
    })
    if (result.status !== 0) fail('The web bundle failed.')
    return bundle_args[bundle_args.indexOf('--output') + 1]
}

// Copies the site into build_dir, which it empties first, so that no file of an earlier build
// stays: the files of platforms/web at its root, the assets in assets/, and the bundle at the
// path it has in <dist>, which is the one index.html loads, e.g. bundle/web.js.
async function copySite(uno_config, bundle_path, build_dir) {
    await rm(build_dir, { recursive: true, force: true })
    await mkdir(build_dir, { recursive: true })
    for (const file of await readdir(SOURCES_DIR)) {
        await cp(path.join(SOURCES_DIR, file), path.join(build_dir, file), copyOptions)
    }

    // A project without its assets folder yet builds without one.
    const assets_path =
        typeof uno_config.assets === 'string' && uno_config.assets.length > 0
            ? path.join(cwd, uno_config.assets)
            : undefined
    if (assets_path && existsSync(assets_path)) {
        await cp(assets_path, path.join(build_dir, 'assets'), copyOptions)
    }

    const site_path = path.relative(path.join(cwd, uno_config.dist), path.join(cwd, bundle_path))
    await mkdir(path.dirname(path.join(build_dir, site_path)), { recursive: true })
    await cp(path.join(cwd, bundle_path), path.join(build_dir, site_path))
}

function parseOptions() {
    try {
        return parseArgs({
            args: process.argv.slice(2),
            options: { config: { type: 'string', default: 'uno.config.json' } },
        }).values
    } catch (error) {
        fail(`${error.message}\n${USAGE}`)
    }
}

async function main() {
    const options = parseOptions()
    if (!existsSync(SOURCES_DIR) || !statSync(SOURCES_DIR).isDirectory()) {
        fail(`The web platform was not found: ${path.relative(cwd, SOURCES_DIR)}`)
    }
    if (!existsSync(path.join(SOURCES_DIR, 'index.html'))) {
        fail(`There is no index.html in ${path.relative(cwd, SOURCES_DIR)}.`)
    }

    const start = performance.now()
    const uno_config = loadUnoConfig(cwd, options.config)
    const build_dir = path.join(cwd, uno_config.dist, 'build/web')
    const bundle_path = bundleWeb(uno_config)
    await copySite(uno_config, bundle_path, build_dir)

    console.log(success(path.relative(cwd, build_dir)))
    console.log(`\n${success(`Completed in ${Math.round(performance.now() - start)} ms`)}\n`)
}

run(main)
