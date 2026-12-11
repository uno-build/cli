// Bundler transforms declared in `uno.config.json` under `transforms`.
// Order here defines plugin execution order in esbuild (UI transforms before typegpu).
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { transformWgslTemplates } from './wgsl.mjs'

export const TRANSFORMS = {
    solid: { ui: true, plugin: createSolidPlugin },
    vue: { ui: true, plugin: createVuePlugin },
    react: {
        ui: true,
        options: (cwd) => ({
            jsx: 'automatic',
            alias: {
                react: path.join(cwd, 'node_modules/react'),
            },
        }),
    },
    typegpu: { plugin: createTypegpuPlugin },
}

export const BUNDLE_TRANSFORMS = new Set(Object.keys(TRANSFORMS))
export const UI_TRANSFORMS = new Set(
    Object.entries(TRANSFORMS)
        .filter(([, transform]) => transform.ui)
        .map(([name]) => name),
)

// Resolves the esbuild options and plugins for the enabled transform names.
export async function resolveTransforms(transforms, cwd) {
    const selected = new Set(transforms)
    const active = Object.entries(TRANSFORMS)
        .filter(([name]) => selected.has(name))
        .map(([, transform]) => transform)
    const options = Object.assign({}, ...active.map((transform) => transform.options?.(cwd) ?? {}))
    const plugins = [
        ...(active.some((transform) => transform.ui) ? [] : [createMissingUiTransformPlugin(cwd)]),
        ...(await Promise.all(
            active.filter((transform) => transform.plugin).map((transform) => transform.plugin(cwd)),
        )),
    ]
    return { options, plugins }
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

function resolveFromProject(cwd, specifier) {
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
    const projectRequire = createRequire(path.join(cwd, 'package.json'))
    return projectRequire.resolve(specifier)
}

function importFromProject(cwd, specifier) {
    return import(pathToFileURL(resolveFromProject(cwd, specifier)).href)
}

function loader(file_path) {
    if (file_path.endsWith('.tsx')) return 'tsx'
    if (file_path.endsWith('.ts')) return 'ts'
    if (file_path.endsWith('.jsx')) return 'jsx'
    return 'js'
}

// TypeGPU compiles `'use gpu'` functions from metadata injected by `unplugin-typegpu`.
// Prefers a project-installed plugin if present, falling back to the CLI's own copy.
async function createTypegpuPlugin(cwd) {
    let mod
    try {
        mod = await importFromProject(cwd, 'unplugin-typegpu/esbuild')
    } catch {
        mod = await import('unplugin-typegpu/esbuild')
    }
    const typegpu = mod.default?.default ?? mod.default
    return typegpu({ exclude: [/[/\\]node_modules[/\\]/] })
}

async function createSolidPlugin(cwd) {
    const [{ transform: transformSolid }, { compilerConfig: compiler_config }] = await Promise.all([
        importFromProject(cwd, '@solidjs/compiler'),
        importFromProject(cwd, '@uno.build/ui/solid/config'),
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

async function createVuePlugin(cwd) {
    const [
        { compilerConfig: compiler_config, compileStyles: compileVueStyles },
        { compileScript, compileTemplate, parse: parseVue },
    ] = await Promise.all([
        importFromProject(cwd, '@uno.build/ui/vue/config'),
        importFromProject(cwd, 'vue/compiler-sfc'),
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
function createMissingUiTransformPlugin(cwd) {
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
