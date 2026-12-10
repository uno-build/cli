// Internal: bundles one entry for one platform, with every option given. `uno bundle` runs it with the options in uno.config.json.
// Its result has the files it wrote, with their sizes, the bytes each package adds to the bundle,
// and with Hermes the files of the bytecode, in bytecodeFiles.
//
// Usage: node commands/bundle/bundler.mjs --platform <web|native> --entry <file> --output <file> --format <esm|cjs>
//                                        --minify <true|false> --transforms <none|list> --hermes <true|false>
//                                        --version <version|none>
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import process from 'node:process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import sourceMap from 'source-map'
import ts from 'typescript'
import { emit, fail, run, step } from '../../lib/output.js'
import { loadJsonConfig, loadTsOptions, resolveEsbuildTarget, runCommand } from './shared.mjs'
import { BUNDLE_TRANSFORMS, UI_TRANSFORMS, hermesBytecodePath } from './config.mjs'
import { createWgslMinifyPlugin, transformWgslTemplates } from './wgsl.mjs'

const { SourceMapConsumer, SourceMapGenerator } = sourceMap
const cwd = process.cwd()
const args = process.argv.slice(2)
const tsconfigPath = path.join(cwd, 'tsconfig.json')
const USAGE =
    'Usage: node commands/bundle/bundler.mjs --platform <web|native> --entry <file> --output <file> --format <esm|cjs> --minify <true|false> --transforms <none|list> --hermes <true|false> --version <version|none>'
// The compilers come with the project's own packages, not with the CLI.
const projectRequire = createRequire(path.join(cwd, 'package.json'))
const SOURCE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.vue']
const OPTIONS = {
    platform: ['web', 'native'],
    entry: null,
    output: null,
    format: ['esm', 'cjs'],
    minify: ['true', 'false'],
    transforms: null,
    hermes: ['true', 'false'],
    version: null,
}
// The hermesc of each host in the hermes-compiler package.
const HERMES_COMPILERS = {
    darwin: 'osx-bin/hermesc',
    linux: 'linux64-bin/hermesc',
    win32: 'win64-bin/hermesc.exe',
}
const JSX_EXTENSIONS = /\.[jt]sx$/
// `@solidjs/vite-plugin` layers these on top of the renderer config; the compiler defaults differ.
const SOLID_BUILT_INS = [
    'For',
    'Show',
    'Switch',
    'Match',
    'Loading',
    'Reveal',
    'Portal',
    'Repeat',
    'Dynamic',
    'Errored',
]

const ESM_CONDITIONS = new Set(['node', 'import', 'default'])

function resolveExportTarget(entry) {
    if (typeof entry === 'string') return entry
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
    for (const [condition, value] of Object.entries(entry)) {
        if (!ESM_CONDITIONS.has(condition)) continue
        const target = resolveExportTarget(value)
        if (target) return target
    }
    return null
}

function resolveFromProject(specifier) {
    const parts = specifier.split('/')
    const pkgName = specifier.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]
    const subpath = '.' + specifier.slice(pkgName.length)
    for (let dir = cwd; ; dir = path.dirname(dir)) {
        const pkgDir = path.join(dir, 'node_modules', pkgName)
        const pkgPath = path.join(pkgDir, 'package.json')
        if (existsSync(pkgPath)) {
            const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
            const exportsField = pkg.exports
            const entry =
                typeof exportsField === 'string'
                    ? subpath === '.'
                        ? exportsField
                        : null
                    : (exportsField?.[subpath] ??
                      (subpath === '.' &&
                      exportsField &&
                      !Object.keys(exportsField).some((key) => key.startsWith('.'))
                          ? exportsField
                          : null))
            const target = resolveExportTarget(entry)
            if (target) return path.join(pkgDir, target)
            break
        }
        if (dir === path.dirname(dir)) break
    }
    return projectRequire.resolve(specifier)
}

function importFromProject(specifier) {
    return import(pathToFileURL(resolveFromProject(specifier)).href)
}

// TypeGPU compiles `'use gpu'` functions from metadata injected by `unplugin-typegpu`.
// Prefers a project-installed plugin if present, falling back to the CLI's own copy.
async function createTypegpuPlugin() {
    let mod
    try {
        mod = await importFromProject('unplugin-typegpu/esbuild')
    } catch {
        mod = await import('unplugin-typegpu/esbuild')
    }
    const typegpu = mod.default?.default ?? mod.default
    return typegpu({ exclude: [/[/\\]node_modules[/\\]/] })
}

function loader(file_path) {
    if (file_path.endsWith('.tsx')) {
        return 'tsx'
    }

    if (file_path.endsWith('.ts')) {
        return 'ts'
    }

    if (file_path.endsWith('.jsx')) {
        return 'jsx'
    }

    return 'js'
}

async function createSolidPlugin() {
    const [{ transform: transformSolid }, { compilerConfig: compiler_config }] = await Promise.all([
        importFromProject('@solidjs/compiler'),
        importFromProject('@uno.build/ui/solid/config'),
    ])
    const options = {
        ...compiler_config.solid,
        builtIns: SOLID_BUILT_INS,
        contextToCustomElements: true,
        wrapConditionals: true,
    }

    return {
        name: 'solid',
        setup(esbuild) {
            esbuild.onLoad({ filter: JSX_EXTENSIONS }, async (args) => {
                const source = await readFile(args.path, 'utf8')
                const result = transformSolid(source, { ...options, filename: args.path })

                return {
                    contents: transformWgslTemplates(result.code, args.path),
                    loader: loader(args.path),
                    resolveDir: path.dirname(args.path),
                }
            })
        },
    }
}

async function createVuePlugin() {
    const [
        { compilerConfig: compiler_config, compileStyles: compileVueStyles },
        { compileScript, compileTemplate, parse: parseVue },
    ] = await Promise.all([
        importFromProject('@uno.build/ui/vue/config'),
        importFromProject('vue/compiler-sfc'),
    ])

    return {
        name: 'vue',
        setup(esbuild) {
            esbuild.onLoad({ filter: /\.vue$/ }, async (args) => {
                const source = await readFile(args.path, 'utf8')
                const { descriptor, errors } = parseVue(source, { filename: args.path })
                if (errors.length > 0) {
                    return { errors: errors.map((error) => ({ text: String(error) })) }
                }

                const id = path.relative(cwd, args.path)
                const scope_id = `data-v-${id}`
                const scoped = descriptor.styles.some((style) => style.scoped)
                const style_rules = await compileVueStyles(descriptor, scope_id)
                const script =
                    descriptor.script || descriptor.scriptSetup
                        ? compileScript(descriptor, {
                              id,
                              isProd: true,
                              genDefaultAs: '__vue_component',
                          })
                        : { content: 'const __vue_component = {};', bindings: {} }
                let contents = script.content

                if (scoped) {
                    contents += `\n__vue_component.__scopeId = ${JSON.stringify(scope_id)};`
                }
                if (style_rules.length > 0) {
                    contents += `\nimport { registerStyleSheet as __unoRegisterStyleSheet } from "@uno.build/ui/vue";\n__unoRegisterStyleSheet(${JSON.stringify(args.path)}, ${JSON.stringify(style_rules)});`
                }

                if (descriptor.template) {
                    const template = compileTemplate({
                        ...compiler_config.template,
                        source: descriptor.template.content,
                        filename: args.path,
                        id,
                        scoped,
                        isProd: true,
                        compilerOptions: {
                            ...compiler_config.template.compilerOptions,
                            bindingMetadata: script.bindings,
                            isTS: script.lang === 'ts',
                        },
                    })
                    if (template.errors.length > 0) {
                        return { errors: template.errors.map((error) => ({ text: String(error) })) }
                    }

                    contents += `\n${template.code}\n__vue_component.render = render;`
                }

                return {
                    contents: transformWgslTemplates(
                        `${contents}\nexport default __vue_component;`,
                        args.path,
                    ),
                    loader: script.lang === 'ts' ? 'ts' : 'js',
                    resolveDir: path.dirname(args.path),
                    watchFiles: script.deps,
                }
            })
        },
    }
}

// Without a UI transform ("solid", "react" or "vue"), bundling fails clearly on JSX or Vue files.
function createMissingUiTransformPlugin() {
    return {
        name: 'missing-ui-transform',
        setup(esbuild) {
            esbuild.onLoad({ filter: /\.(?:vue|[jt]sx)$/ }, (args) => ({
                errors: [
                    {
                        text: `\`transforms\` in uno.config.json must include "solid", "react" or "vue" to bundle ${path.relative(cwd, args.path)}.`,
                    },
                ],
            }))
        },
    }
}

// esbuild leaves out the initialization of a lazily evaluated module, such as one a dynamic import()
// also reaches, when a module without side effects re-exports it with `export *`, so its bindings stay
// undefined. Babylon.js re-exports each `x.pure.js` from `x.js` that way. Keeping the side effects of the
// modules with `export *` makes esbuild initialize what they re-export.
function createReexportsPlugin() {
    const reexports = new Map()

    return {
        name: 'reexports',
        setup(esbuild) {
            esbuild.onResolve({ filter: /.*/ }, async (args) => {
                if (args.pluginData === 'reexports' || args.kind === 'entry-point') {
                    return undefined
                }

                const result = await esbuild.resolve(args.path, {
                    kind: args.kind,
                    importer: args.importer,
                    resolveDir: args.resolveDir,
                    pluginData: 'reexports',
                })
                if (result.errors.length > 0 || result.external) {
                    return undefined
                }
                if (!reexports.has(result.path)) {
                    reexports.set(
                        result.path,
                        /^export \* from /m.test(await readFile(result.path, 'utf8')),
                    )
                }

                return reexports.get(result.path) ? { ...result, sideEffects: true } : result
            })
        },
    }
}

// Applies the `paths` of tsconfig.json to every import, as the editor does. esbuild applies them itself only to the files
// of the project, not to those in node_modules, such as three's addons, which import "three".
function createPathsPlugin(tsOptions) {
    const base = tsOptions.baseUrl ?? tsOptions.pathsBasePath ?? cwd
    // Exact patterns first, then the wildcard ones by longest prefix, as TypeScript matches them.
    const patterns = Object.entries(tsOptions.paths ?? {})
        .map(([pattern, targets]) => {
            const [prefix, suffix = ''] = pattern.split('*')
            return { exact: !pattern.includes('*'), prefix, suffix, targets }
        })
        .sort(
            (left, right) =>
                Number(right.exact) - Number(left.exact) ||
                right.prefix.length - left.prefix.length,
        )

    return {
        name: 'paths',
        setup(esbuild) {
            if (patterns.length === 0) {
                return
            }

            esbuild.onResolve({ filter: /^[^./]/ }, async (args) => {
                for (const { exact, prefix, suffix, targets } of patterns) {
                    const matches = exact
                        ? args.path === prefix
                        : args.path.startsWith(prefix) &&
                          args.path.endsWith(suffix) &&
                          args.path.length >= prefix.length + suffix.length
                    if (!matches) {
                        continue
                    }

                    const wildcard = args.path.slice(
                        prefix.length,
                        args.path.length - suffix.length,
                    )
                    for (const target of targets) {
                        const result = await esbuild.resolve(
                            path.resolve(base, target.replace('*', wildcard)),
                            {
                                kind: args.kind,
                                resolveDir: cwd,
                            },
                        )
                        if (result.errors.length === 0) {
                            return result
                        }
                    }
                }

                return undefined
            })
        },
    }
}

function parseArgs() {
    const options = {}

    for (let index = 0; index < args.length; index += 2) {
        const name = args[index].startsWith('--') ? args[index].slice(2) : undefined
        const value = args[index + 1]

        if (!(name in OPTIONS) || name in options || value === undefined) {
            fail(`Invalid arguments: ${args.join(' ')}`, {
                code: 'usage',
                exitCode: 2,
                hint: USAGE,
            })
        }
        if (OPTIONS[name] && !OPTIONS[name].includes(value)) {
            fail(`\`--${name}\` must be one of: ${OPTIONS[name].join(', ')}.`, {
                code: 'invalid_arg',
                exitCode: 2,
                arg: name,
                value,
                options: OPTIONS[name].map((option) => ({ value: option })),
            })
        }

        options[name] = value
    }

    const missing = Object.keys(OPTIONS).filter((name) => !(name in options))
    if (missing.length > 0) {
        fail(`Missing ${missing.map((name) => `\`--${name}\``).join(', ')}.`, {
            code: 'missing_arg',
            exitCode: 2,
            arg: missing[0],
            hint: USAGE,
        })
    }

    const entryPath = path.resolve(cwd, options.entry)
    if (!ts.sys.fileExists(entryPath)) {
        fail(`Entry file not found: ${options.entry}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'entry',
            value: options.entry,
        })
    }
    if (options.hermes === 'true' && options.platform !== 'native') {
        fail('`--hermes true` only applies to `--platform native`.', {
            code: 'arg_not_applicable',
            exitCode: 2,
            arg: 'hermes',
        })
    }

    const transforms = parseTransforms(options.transforms)

    return {
        platform: options.platform,
        entryPath,
        outputPath: path.resolve(cwd, options.output),
        format: options.format,
        minify: options.minify === 'true',
        transforms,
        hermes: options.hermes === 'true',
        version: options.version === 'none' ? undefined : options.version,
    }
}

function parseTransforms(value) {
    if (value === 'none') return []
    const transforms = [...new Set(value.split(',').filter(Boolean))]
    if (transforms.length === 0 || transforms.some((name) => !BUNDLE_TRANSFORMS.has(name))) {
        fail(
            `\`--transforms\` must be "none" or a comma-separated list of: ${[...BUNDLE_TRANSFORMS].join(', ')}.`,
            {
                code: 'invalid_arg',
                exitCode: 2,
                arg: 'transforms',
                value,
            },
        )
    }
    const uiTransforms = transforms.filter((name) => UI_TRANSFORMS.has(name))
    if (uiTransforms.length > 1) {
        fail(
            `\`--transforms\` cannot combine more than one of: ${[...UI_TRANSFORMS].join(', ')}.`,
            {
                code: 'invalid_arg',
                exitCode: 2,
                arg: 'transforms',
                value,
            },
        )
    }
    return transforms
}

// tsconfig.json is optional: without it esbuild uses its defaults.
export function projectTsOptions() {
    return ts.sys.fileExists(tsconfigPath) ? loadTsOptions(cwd, tsconfigPath) : {}
}

// The options of esbuild for one bundle, for build() here and for the context() of uno run --platform web,
// which watches and serves it.
export async function esbuildOptions({
    platform: target_platform,
    transforms = [],
    entryPath,
    outputPath,
    format,
    minify,
    version,
    tsOptions,
}) {
    const target = resolveEsbuildTarget(tsOptions.target)
    // The native runtime runs no modules, and the web page loads the bundle as a classic script, so the esm format runs the app in an
    // async function, for its top-level await, and reports what it throws as uncaught, as browsers do for modules.
    const wrap_async = format === 'esm'
    const active = new Set(transforms)
    const hasReact = active.has('react')
    const hasSolid = active.has('solid')
    const hasVue = active.has('vue')
    const hasTypegpu = active.has('typegpu')

    return {
        entryPoints: [entryPath],
        bundle: true,
        platform: 'browser',
        format,
        minify,
        metafile: true,
        sourcemap: true,
        // PlayCanvas workers fall back to it under Node; their source is only stringified into a Worker.
        external: ['node:worker_threads'],
        resolveExtensions: [
            ...SOURCE_EXTENSIONS.map((extension) => `.${target_platform}${extension}`),
            ...SOURCE_EXTENSIONS,
            '.css',
            '.json',
        ],
        outfile: outputPath,
        ...(ts.sys.fileExists(tsconfigPath) ? { tsconfig: tsconfigPath } : {}),
        banner: {
            js: wrap_async ? `(async () => {\n"use strict";` : '',
        },
        footer: {
            js: wrap_async ? '})().catch(reportError);' : '',
        },
        define: {
            'import.meta.url': 'undefined',
            // App.version of @uno.build/runtime: the version of the app in uno.config.json.
            __UNO_APP_VERSION__: JSON.stringify(version) ?? 'undefined',
            __VUE_OPTIONS_API__: 'true',
            __VUE_PROD_DEVTOOLS__: 'false',
            __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
        },
        ...(target_platform === 'native' ? { supported: { 'dynamic-import': false } } : {}),
        ...(hasReact ? { jsx: 'automatic' } : {}),
        ...(hasReact
            ? {
                  alias: {
                      react: path.join(cwd, 'node_modules/react'),
                  },
              }
            : {}),
        plugins: [
            createPathsPlugin(tsOptions),
            createReexportsPlugin(),
            ...(hasSolid
                ? [await createSolidPlugin()]
                : hasVue
                  ? [await createVuePlugin()]
                  : hasReact
                    ? []
                    : [createMissingUiTransformPlugin()]),
            ...(hasTypegpu ? [await createTypegpuPlugin()] : []),
            createWgslMinifyPlugin(),
        ],
        ...(target ? { target } : {}),
    }
}

function resolveInputGroup(input_path) {
    let directory = path.dirname(path.resolve(cwd, input_path))

    while (directory !== cwd && directory !== path.dirname(directory)) {
        const package_json_path = path.join(directory, 'package.json')

        if (ts.sys.fileExists(package_json_path)) {
            const package_json = loadJsonConfig(cwd, package_json_path, package_json_path)
            return package_json.name
        }

        directory = path.dirname(directory)
    }

    return 'app'
}

// What the bundle is made of: the bytes each package adds to output_path, largest first, with the
// project's own code as "app", as { name, size }.
export function bundlePackages(output_path, metafile) {
    const output_entry = Object.entries(metafile.outputs).find(
        ([metafile_output_path]) => path.resolve(cwd, metafile_output_path) === output_path,
    )
    if (!output_entry) return []
    const groups = new Map([['app', 0]])

    for (const [input_path, input] of Object.entries(output_entry[1].inputs)) {
        const group = resolveInputGroup(input_path)
        groups.set(group, (groups.get(group) ?? 0) + input.bytesInOutput)
    }

    return [...groups]
        .sort((left, right) => right[1] - left[1])
        .map(([name, size]) => ({ name, size }))
}

// The files written for one bundle, with their sizes in bytes: the output, with its gzip size,
// and its source map.
async function bundleFiles(outputPath) {
    const sourceMapPath = `${outputPath}.map`
    const [output, { size: sourceMapSize }] = await Promise.all([
        readFile(outputPath),
        stat(sourceMapPath),
    ])
    return [
        { file: outputPath, size: output.byteLength, gzip: gzipSync(output).byteLength },
        { file: sourceMapPath, size: sourceMapSize },
    ]
}

// hermesc comes from the hermes-compiler version that @uno.build/runtime pins, so the bytecode matches the Hermes of its release.
function resolveHermesCompiler() {
    const compiler = HERMES_COMPILERS[process.platform]
    if (!compiler) {
        fail(`Hermes has no compiler for ${process.platform}.`, { code: 'unsupported' })
    }

    const runtimeRequire = createRequire(projectRequire.resolve('@uno.build/runtime'))
    return path.join(
        path.dirname(runtimeRequire.resolve('hermes-compiler/package.json')),
        'hermesc',
        compiler,
    )
}

async function composeHermesSourceMap(output_path, hermes_source_map_path) {
    const source_map_path = `${output_path}.map`
    const [source_map_text, hermes_source_map_text] = await Promise.all([
        readFile(source_map_path, 'utf8'),
        readFile(hermes_source_map_path, 'utf8'),
    ])
    const source_map_consumer = new SourceMapConsumer(JSON.parse(source_map_text))
    const hermes_source_map = JSON.parse(hermes_source_map_text)
    const hermes_source_map_consumer = new SourceMapConsumer(hermes_source_map)
    const composed_source_map = SourceMapGenerator.fromSourceMap(hermes_source_map_consumer)

    composed_source_map.applySourceMap(
        source_map_consumer,
        output_path,
        path.dirname(source_map_path),
    )

    const composed_source_map_json = composed_source_map.toJSON()
    composed_source_map_json.sources = composed_source_map_json.sources.map((source) =>
        path.isAbsolute(source)
            ? path.relative(path.dirname(hermes_source_map_path), source)
            : source,
    )
    composed_source_map_json.x_hermes_function_offsets = hermes_source_map.x_hermes_function_offsets

    await writeFile(hermes_source_map_path, `${JSON.stringify(composed_source_map_json)}\n`, 'utf8')
}

async function runHermes(outputPath) {
    const hermesOutputPath = hermesBytecodePath(outputPath)
    const hermesArgs = [
        '-O',
        '-Xes6-block-scoping',
        '-Wno-undefined-variable',
        '-emit-binary',
        '-output-source-map',
        '-out',
        hermesOutputPath,
        outputPath,
    ]

    await runCommand(cwd, resolveHermesCompiler(), hermesArgs, { source: 'hermesc' })

    const hermesSourceMapPath = `${hermesOutputPath}.map`
    await composeHermesSourceMap(outputPath, hermesSourceMapPath)

    const files = await bundleFiles(hermesOutputPath)
    const [mainFile] = files
    emit('artifact', { file: mainFile.file, size: mainFile.size, gzip: mainFile.gzip })
    return files
}

// A message of esbuild, as it goes in an event: { text, file, line, column, lineText }.
function esbuildMessage({ text, location }) {
    if (!location) return { text }
    const { file, line, column, lineText } = location
    return { text, file, line, column: column + 1, lineText }
}

// Bundles with esbuild, which prints nothing: its warnings are warn events and its errors the
// error event, with each one in errors.
async function bundle(options) {
    let result
    try {
        result = await build({ ...options, logLevel: 'silent' })
    } catch (error) {
        if (!Array.isArray(error.errors)) throw error
        const errors = error.errors.map(esbuildMessage)
        const first = errors[0]
        const where = first?.file ? `${first.file}:${first.line}:${first.column}: ` : ''
        fail(
            `The bundle has ${errors.length} error${errors.length === 1 ? '' : 's'}: ${where}${first?.text ?? error.message}`,
            {
                code: 'bundle_failed',
                errors,
            },
        )
    }
    for (const warning of result.warnings.map(esbuildMessage)) {
        const where = warning.file ? `${warning.file}:${warning.line}:${warning.column}: ` : ''
        emit('warn', { text: `${where}${warning.text}`, ...warning })
    }
    return result
}

async function main() {
    const { platform, entryPath, outputPath, format, minify, transforms, hermes, version } =
        parseArgs()
    const options = await esbuildOptions({
        platform,
        transforms,
        entryPath,
        outputPath,
        format,
        minify,
        version,
        tsOptions: projectTsOptions(),
    })
    const entry = path.relative(cwd, entryPath)
    const { files, packages } = await step(
        `Bundling ${entry} for ${platform} with esbuild`,
        async () => {
        const { metafile } = await bundle(options)
        const files = await bundleFiles(outputPath)
        const packages = bundlePackages(outputPath, metafile)
        const [mainFile] = files
        emit('artifact', {
            file: mainFile.file,
            size: mainFile.size,
            gzip: mainFile.gzip,
            modules: packages.filter((pkg) => pkg.size > 0),
        })
        return { files, packages }
    })
    return {
        platform,
        entry: entryPath,
        files,
        packages,
        ...(hermes
            ? {
                  bytecodeFiles: await step('Compiling to Hermes bytecode', () =>
                      runHermes(outputPath),
                  ),
              }
            : {}),
    }
}

// Only as a script: run/web.mjs imports it for esbuildOptions.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(main)
