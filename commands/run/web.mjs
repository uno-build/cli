// Runs the app on the web: serves it with the server of esbuild and opens it in the browser, until
// Ctrl+C closes the server, or --timeout, or with --exit-on-error a bundle that fails. "uno run --platform web"
// runs it. Its result is { platform, url, ended, bundles, failed }: ended is stopped, timeout or
// error, and bundles and failed count the bundles and those that failed.
//
// esbuild watches the code and bundles it again on each change, into memory, and the page
// reloads itself then: the bundle starts with a script that listens to /esbuild, which esbuild
// tells when it bundled again. The bundle is the one of bundles.web in uno.config.json, not
// minified, to debug it. Each bundle is a step, whose errors are warn events, and the URLs where
// the app is served url events. The console of the page stays in the browser.
//
// The site is <dist>/run/web, like the one of uno build --platform web (see build/web/build.mjs), but with
// links to the files of platforms/web and to the assets, instead of copies, so a change to them
// shows on the next reload too.
//
// With --site, it serves that site as it is instead, like the one of a build of the history (see uno run --build): it
// bundles nothing, and its result has the site instead of the counts of the bundles.
//
// Usage: node commands/run/web.mjs [--site <dir>] [--config <file>] [--timeout <seconds>] [--exit-on-error]
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, symlink } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { context } from 'esbuild'
import { openBrowser } from '../../lib/browser.js'
import { emit, fail, run, step } from '../../lib/output.js'
import { loadUnoConfig, resolveBundleArgs } from '../bundle/config.mjs'
import { bundlePackages, esbuildOptions, projectTsOptions } from '../bundle/bundler.mjs'

const cwd = process.cwd()
const USAGE =
    'Usage: node commands/run/web.mjs [--site <dir>] [--config <file>] [--timeout <seconds>] [--exit-on-error]'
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
    const transforms = arg('transforms')
    return {
        platform: 'web',
        entryPath: path.resolve(cwd, arg('entry')),
        outputPath: path.join(site_dir, output),
        format: arg('format'),
        minify: false,
        transforms: transforms === 'none' ? [] : transforms.split(','),
        version: arg('version') === 'none' ? undefined : arg('version'),
        tsOptions: projectTsOptions(),
    }
}

// Each bundle as a step, with its errors and warnings as warn events and its bundle size and
// module breakdown as an artifact event. onEnd(result) is called after each one.
function reportPlugin(entry, outputPath, onEnd) {
    let count = 0
    let id
    const title = `Bundling ${entry} for web with esbuild`
    return {
        name: 'uno-run-report',
        setup(build) {
            build.onStart(() => {
                id = `${process.pid}.bundle.${++count}`
                emit('step', { id, title, status: 'start' })
            })
            build.onEnd((result) => {
                for (const message of [...result.errors, ...result.warnings]) {
                    const where = message.location
                        ? `${message.location.file}:${message.location.line}:${message.location.column + 1}: `
                        : ''
                    emit('warn', { text: `${where}${message.text}`, parent: id })
                }
                if (result.errors.length === 0) {
                    const mainFile = result.outputFiles?.find(
                        (file) => path.resolve(file.path) === outputPath,
                    )
                    if (mainFile && result.metafile) {
                        emit('artifact', {
                            file: outputPath,
                            size: mainFile.contents.byteLength,
                            gzip: gzipSync(mainFile.contents).byteLength,
                            modules: bundlePackages(outputPath, result.metafile).filter(
                                (pkg) => pkg.size > 0,
                            ),
                            parent: id,
                        })
                    }
                }
                const status = result.errors.length > 0 ? 'fail' : 'done'
                emit('step', { id, title, status })
                onEnd(result)
            })
        },
    }
}

function parseOptions() {
    try {
        return parseArgs({
            args: process.argv.slice(2),
            options: {
                config: { type: 'string', default: 'uno.config.json' },
                site: { type: 'string' },
                timeout: { type: 'string' },
                'exit-on-error': { type: 'boolean', default: false },
            },
        }).values
    } catch (error) {
        fail(error.message, { code: 'usage', exitCode: 2, hint: USAGE })
    }
}

// Serves the site of dir as it is, and opens it, until Ctrl+C or the timeout.
async function serveSite(dir, options) {
    if (!existsSync(path.join(dir, 'index.html'))) {
        fail(`There is no index.html in ${dir}.`, { code: 'invalid_arg', exitCode: 2, arg: 'site', value: dir })
    }
    let end
    const ended = new Promise((resolve) => (end = resolve))
    process.on('SIGINT', () => end('stopped'))
    if (options.timeout) setTimeout(() => end('timeout'), Number(options.timeout) * 1000)
    const ctx = await context({ logLevel: 'silent' })
    const url = await serve(ctx, dir)
    const how = await ended
    await ctx.dispose()
    return { platform: 'web', url, site: path.resolve(dir), ended: how }
}

// Serves dir with the server of esbuild, says its URLs and opens the first, which it resolves to.
async function serve(ctx, dir) {
    const label = path.relative(cwd, dir) || dir
    return step(`Serving ${label}`, async () => {
        const { hosts, port } = await ctx.serve({ servedir: dir })

        // localhost first: it is the one that opens, and a secure context, which WebGPU needs.
        const local_url = `http://localhost:${port}`
        emit('url', { kind: 'local', url: local_url })
        for (const host of hosts.filter(
            (host) => host !== '127.0.0.1' && host !== '::1' && !host.includes(':'),
        )) {
            // Without WebGPU: it is not a secure context.
            emit('url', { kind: 'network', url: `http://${host}:${port}`, secure: false })
        }
        openBrowser(local_url)
        return local_url
    })
}

async function main() {
    const options = parseOptions()
    if (options.site) return serveSite(options.site, options)
    if (!existsSync(path.join(SOURCES_DIR, 'index.html'))) {
        fail(`There is no index.html in ${path.relative(cwd, SOURCES_DIR)}.`, {
            code: 'no_platform',
        })
    }

    const uno_config = loadUnoConfig(cwd, options.config)
    const site_dir = path.join(cwd, uno_config.dist, 'run/web')
    await linkSite(uno_config, site_dir)

    const bundle = bundleOptions(uno_config, site_dir)
    const esbuild_options = await esbuildOptions(bundle)
    const counts = { bundles: 0, failed: 0 }
    // The errors of the last bundle, as the ones of uno bundle: { text, file, line, column }.
    let errors = []
    let firstBundled
    const first_bundle = new Promise((resolve) => (firstBundled = resolve))
    // Resolves with how it ended: stopped by Ctrl+C, timeout, or error with --exit-on-error.
    let end
    const ended = new Promise((resolve) => (end = resolve))
    const ctx = await context({
        ...esbuild_options,
        banner: { js: LIVE_RELOAD + esbuild_options.banner.js },
        plugins: [
            ...esbuild_options.plugins,
            reportPlugin(path.relative(cwd, bundle.entryPath), bundle.outputPath, (result) => {
                counts.bundles++
                errors = result.errors.map(({ text, location }) =>
                    location
                        ? {
                              text,
                              file: location.file,
                              line: location.line,
                              column: location.column + 1,
                          }
                        : { text },
                )
                if (result.errors.length > 0) {
                    counts.failed++
                    if (options['exit-on-error']) end('error')
                }
                firstBundled()
            }),
        ],
        // Served from memory: nothing is written into the site.
        write: false,
        logLevel: 'silent',
    })
    process.on('SIGINT', () => end('stopped'))
    if (options.timeout) setTimeout(() => end('timeout'), Number(options.timeout) * 1000)

    await ctx.watch()
    await first_bundle
    const local_url = await serve(ctx, site_dir)

    const how = await ended
    await ctx.dispose()
    if (how === 'error') {
        const [first] = errors
        const where = first?.file ? `${first.file}:${first.line}:${first.column}: ` : ''
        fail(`The web bundle failed: ${where}${first?.text}`, {
            code: 'bundle_failed',
            errors,
            ...counts,
        })
    }
    return { platform: 'web', url: local_url, ended: how, ...counts }
}

run(main)
