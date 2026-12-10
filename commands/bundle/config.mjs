// Reads uno.config.json and turns it into the options of `uno bundle`.
import path from 'node:path'
import { MAX_BUILD_NUMBER, checkBuildNumber } from '../../lib/build-number.js'
import { fail, loadJsonConfig } from './shared.mjs'

// uno.config.json says something it cannot: an invalid_config error.
function invalidConfig(message) {
    fail(message, { code: 'invalid_config' })
}

const BUNDLE_FORMATS = new Set(['cjs', 'esm'])
export const UI_TRANSFORMS = new Set(['solid', 'react', 'vue'])
export const BUNDLE_TRANSFORMS = new Set([...UI_TRANSFORMS, 'typegpu'])

export function resolveBundleArgs(uno_config, target_platform) {
    const bundle_config = uno_config.bundles?.[target_platform]
    if (!bundle_config || typeof bundle_config !== 'object' || Array.isArray(bundle_config)) {
        invalidConfig(`\`uno.config.json\` must define a \`bundles.${target_platform}\` object.`)
    }

    const output = bundle_config.output
    if (typeof output !== 'string' || output.length === 0) {
        invalidConfig(
            `\`uno.config.json\` must define a non-empty string \`bundles.${target_platform}.output\`.`,
        )
    }

    const { format = 'esm' } = bundle_config
    if (!BUNDLE_FORMATS.has(format)) {
        invalidConfig(
            `\`bundles.${target_platform}.format\` must be "cjs" or "esm" when specified in \`uno.config.json\`.`,
        )
    }

    const minify = bundle_config.minify
    if (typeof minify !== 'boolean') {
        invalidConfig(
            `\`uno.config.json\` must define a boolean \`bundles.${target_platform}.minify\`.`,
        )
    }

    const { hermes = false } = bundle_config
    if (typeof hermes !== 'boolean') {
        invalidConfig(
            `\`bundles.${target_platform}.hermes\` must be a boolean when specified in \`uno.config.json\`.`,
        )
    }

    const transforms = uno_config.transforms?.length
        ? [...new Set(uno_config.transforms)].join(',')
        : 'none'

    return [
        '--platform',
        target_platform,
        '--entry',
        uno_config.entry,
        '--output',
        path.join(uno_config.dist, output),
        '--format',
        format,
        '--minify',
        String(minify),
        '--transforms',
        transforms,
        '--hermes',
        String(hermes),
        '--version',
        uno_config.version ?? 'none',
    ]
}

// Hermes compiles the bundle to bytecode next to it with the .hbc extension, where main.mm loads it from.
export function hermesBytecodePath(bundle_path) {
    return `${bundle_path.slice(0, -path.extname(bundle_path).length)}.hbc`
}

// config_path defaults to uno.config.json in cwd. Its paths stay relative to cwd, the project root.
export function loadUnoConfig(cwd, config_path = 'uno.config.json') {
    const uno_config = loadJsonConfig(cwd, path.resolve(cwd, config_path), config_path)

    // Projects made before uno create wrote it have none.
    if (uno_config.id !== undefined && (typeof uno_config.id !== 'string' || !uno_config.id)) {
        invalidConfig('`uno.config.json` must define `id` as a non-empty string.')
    }
    if (typeof uno_config.entry !== 'string' || uno_config.entry.length === 0) {
        invalidConfig('`uno.config.json` must define a non-empty string `entry`.')
    }
    if (uno_config.transforms !== undefined) {
        if (
            !Array.isArray(uno_config.transforms) ||
            uno_config.transforms.some((name) => !BUNDLE_TRANSFORMS.has(name))
        ) {
            invalidConfig(
                `\`uno.config.json\` must define \`transforms\` as an array of: ${[...BUNDLE_TRANSFORMS].join(', ')}.`,
            )
        }
        const uiTransforms = [...new Set(uno_config.transforms)].filter((name) =>
            UI_TRANSFORMS.has(name),
        )
        if (uiTransforms.length > 1) {
            invalidConfig(
                `\`uno.config.json\` \`transforms\` cannot combine more than one of: ${[...UI_TRANSFORMS].join(', ')}.`,
            )
        }
    }
    if (typeof uno_config.dist !== 'string' || uno_config.dist.length === 0) {
        invalidConfig('`uno.config.json` must define a non-empty string `dist`.')
    }
    if (
        uno_config.build !== undefined &&
        (typeof uno_config.build !== 'number' || checkBuildNumber(uno_config.build) !== true)
    ) {
        invalidConfig(
            `\`uno.config.json\` must define \`build\` as a whole number from 1 to ${MAX_BUILD_NUMBER}, greater for each upload to the stores: ${JSON.stringify(uno_config.build)}`,
        )
    }

    return uno_config
}
