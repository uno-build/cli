// Runs the app on the web: serves it with the server of esbuild and opens it in the browser, until
// Ctrl+C closes the server. "uno run web" runs it, and passes its gutter in UNO_GUTTER.
//
// esbuild watches the code and bundles it again on each change, into memory, and the page
// reloads itself then: the bundle starts with a script that listens to /esbuild, which esbuild
// tells when it bundled again. The bundle is the one of bundles.web in uno.config.json, not
// minified, to debug it.
//
// The site is <dist>/run/web, like the one of uno build web (see build/web/build.mjs), but with
// links to the files of platforms/web and to the assets, instead of copies, so a change to them
// shows on the next reload too.
//
// Usage: node commands/run/web.mjs [--config <file>]
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { context } from 'esbuild'
import { fail, run } from '../../lib/args.js'
import { badge, colorize, colors, row } from '../../lib/style.js'
import { loadUnoConfig, resolveBundleArgs } from '../bundle/config.mjs'
import { esbuildOptions, projectTsOptions } from '../bundle/bundler.mjs'

const cwd = process.cwd()
const USAGE = 'Usage: node commands/run/web.mjs [--config <file>]'
const SOURCES_DIR = path.join(cwd, 'platforms/web')
// Prepended to the bundle: reloads the page when esbuild bundled again.
const LIVE_RELOAD =
    "new EventSource('/esbuild').addEventListener('change', () => location.reload());\n"

// Links into site_dir the files of platforms/web and the assets, after emptying it.
async function linkSite(uno_config, site_dir) {
    await rm(site_dir, { recursive: true, force: true })
    await mkdir(site_dir, { recursive: true })
    const links = (await readdir(SOURCES_DIR)).map((file) => [path.join(SOURCES_DIR, file), file])
    // A project without its assets folder yet runs without one.
    if (typeof uno_config.assets === 'string' && uno_config.assets.length > 0) {
        const assets_path = path.join(cwd, uno_config.assets)
        if (existsSync(assets_path)) links.push([assets_path, 'assets'])
    }
    for (const [from, file] of links) {
        // A junction on Windows, which needs no rights to make, for a folder.
        await symlink(from, path.join(site_dir, file), 'junction')
    }
}

// The options of the web bundle in uno.config.json, as esbuildOptions takes them. Its output
// goes into the site, at the path it has in <dist>, the one index.html loads: esbuild serves it
// from memory there.
function bundleOptions(uno_config, site_dir) {
    const bundle_args = resolveBundleArgs(uno_config, 'web')
    const arg = (name) => bundle_args[bundle_args.indexOf(`--${name}`) + 1]
    const output = path.relative(path.join(cwd, uno_config.dist), path.join(cwd, arg('output')))
    const components = arg('components')
    return {
        platform: 'web',
        entryPath: path.resolve(cwd, arg('entry')),
        outputPath: path.join(site_dir, output),
        format: arg('format'),
        minify: false,
        components: components === 'none' ? undefined : components,
        version: arg('version') === 'none' ? undefined : arg('version'),
        tsOptions: projectTsOptions(),
    }
}

// A row for each bundle: what was bundled and in how long, or how many errors, which esbuild
// prints above. onEnd is called after each one, so that the first one shows above the server.
function reportPlugin(entry, onEnd) {
    let start
    return {
        name: 'uno-run-report',
        setup(build) {
            build.onStart(() => {
                start = performance.now()
            })
            build.onEnd((result) => {
                const time = colorize(`${Math.round(performance.now() - start)} ms`, colors.dim)
                const errors = result.errors.length
                console.log(
                    errors > 0
                        ? badge('web', 'cancelled', `${errors} error${errors === 1 ? '' : 's'}`)
                        : badge('web', 'done', `${entry}   ${time}`),
                )
                onEnd()
            })
        },
    }
}

function openBrowser(url) {
    const [command, args] =
        process.platform === 'darwin'
            ? ['open', [url]]
            : process.platform === 'win32'
              ? ['cmd', ['/c', 'start', '', url]]
              : ['xdg-open', [url]]
    // Without a browser to open, the URL is printed anyway.
    spawn(command, args, { stdio: 'ignore', detached: true })
        .on('error', () => {})
        .unref()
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
    if (!existsSync(path.join(SOURCES_DIR, 'index.html'))) {
        fail(`There is no index.html in ${path.relative(cwd, SOURCES_DIR)}.`)
    }

    const uno_config = loadUnoConfig(cwd, options.config)
    const site_dir = path.join(cwd, uno_config.dist, 'run/web')
    await linkSite(uno_config, site_dir)

    const bundle = bundleOptions(uno_config, site_dir)
    const esbuild_options = await esbuildOptions(bundle)
    let firstBundled
    const first_bundle = new Promise((resolve) => (firstBundled = resolve))
    const ctx = await context({
        ...esbuild_options,
        banner: { js: LIVE_RELOAD + esbuild_options.banner.js },
        plugins: [
            ...esbuild_options.plugins,
            reportPlugin(path.relative(cwd, bundle.entryPath), () => firstBundled()),
        ],
        // Served from memory: nothing is written into the site.
        write: false,
        logLevel: 'error',
    })
    await ctx.watch()
    await first_bundle
    const { hosts, port } = await ctx.serve({ servedir: site_dir })

    // localhost first: it is the one that opens, and a secure context, which WebGPU needs.
    const local_url = `http://localhost:${port}`
    const network_urls = hosts
        .filter((host) => host !== '127.0.0.1' && host !== '::1' && !host.includes(':'))
        .map((host) => `http://${host}:${port}`)
    console.log()
    console.log(badge('serve', 'done', colorize(local_url, colors.cyan)))
    for (const url of network_urls) {
        console.log(
            row(colorize(`${url}   (network, without WebGPU: not a secure context)`, colors.dim)),
        )
    }
    console.log(`\n${row(colorize('Ctrl+C stops the server', colors.dim))}\n`)
    openBrowser(local_url)

    process.on('SIGINT', async () => {
        await ctx.dispose()
        console.log()
        process.exit(0)
    })
}

run(main)
