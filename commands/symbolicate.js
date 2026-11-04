// Maps the bundle positions in a stack trace or log back to the sources with the bundle's source map.
//
// Usage: uno symbolicate [<file>] [--sourcemap <file>]
//
// Without <file> it reads standard input (`pbpaste | uno symbolicate`, `adb logcat | uno symbolicate`).
// Without --sourcemap it uses the map of the native bundle in uno.config.json.
import path from 'node:path'
import process from 'node:process'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { fail } from './bundle/shared.mjs'
import { hermesBytecodePath, loadUnoConfig } from './bundle/config.mjs'
import { pipeLines } from './bundle/console.mjs'

const cwd = process.cwd()
const USAGE = 'Usage: uno symbolicate [<file>] [--sourcemap <file>]'

// Rewrites `<bundle>:<line>:<column>` with the original position from the bundle's source map. The bundle is the
// map's file without `.map`, matched with any directory in front, since device logs show it under the app's path.
// Throws when the source map can't be read.
function createStackTranslator(cwd, map_path) {
    let source_map
    try {
        source_map = new SourceMap(JSON.parse(readFileSync(map_path, 'utf8')))
    } catch (error) {
        throw new Error(`Source map not available (${error.message})`)
    }

    const map_dir = path.dirname(map_path)
    const bundle_name = path.basename(map_path).replace(/\.map$/, '')
    const escaped_name = bundle_name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const position = new RegExp(`(?:[^\\s()]*/)?${escaped_name}:(\\d+):(\\d+)`, 'g')

    return (line) =>
        line.replace(position, (match, line_number, column) => {
            const entry = source_map.findEntry(Number(line_number) - 1, Number(column) - 1)
            if (!entry?.originalSource) {
                return match
            }

            const source = path.relative(cwd, path.resolve(map_dir, entry.originalSource))
            return `${source}:${entry.originalLine + 1}:${entry.originalColumn + 1}`
        })
}

function parseArgs() {
    const args = process.argv.slice(2)
    let input_path
    let map_path

    for (let index = 0; index < args.length; index++) {
        const arg = args[index]
        if (arg === '--sourcemap') {
            map_path = args[++index]
            if (map_path === undefined) {
                fail(USAGE)
            }
        } else if (arg.startsWith('--') || input_path !== undefined) {
            fail(USAGE)
        } else {
            input_path = arg
        }
    }

    return { input_path, map_path }
}

function nativeMapPath() {
    const uno_config = loadUnoConfig(cwd)
    const output = uno_config.bundles?.native?.output
    if (typeof output !== 'string' || output.length === 0) {
        fail('`uno.config.json` must define `bundles.native.output`, or pass `--sourcemap <file>`.')
    }

    const bundle_path = uno_config.bundles.native.hermes ? hermesBytecodePath(output) : output
    return path.join(uno_config.dist, `${bundle_path}.map`)
}

function main() {
    const { input_path, map_path = nativeMapPath() } = parseArgs()
    if (input_path !== undefined && !existsSync(input_path)) {
        fail(`File not found: ${input_path}`)
    }

    let translate
    try {
        translate = createStackTranslator(cwd, path.resolve(cwd, map_path))
    } catch (error) {
        fail(error.message)
    }

    const input = input_path === undefined ? process.stdin : createReadStream(input_path)
    pipeLines(input, process.stdout, translate)
}

main()
