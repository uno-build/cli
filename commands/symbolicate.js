// Maps the bundle positions in a stack trace or log back to the sources with the bundle's source map.
// Each line, mapped, is an output event of source symbolicate, and its result has the source map
// and how many lines it read.
//
// Usage: uno symbolicate [<file>] [--sourcemap <file>]
//
// Without <file> it reads standard input (`pbpaste | uno symbolicate`, `adb logcat | uno symbolicate`).
// Without --sourcemap it uses the map of the native bundle in uno.config.json.
import path from 'node:path'
import process from 'node:process'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { defineArgs, fail, firstAsFlag, parseFlags, resolveArgs, run } from '../lib/args.js'
import { eachLine, emit } from '../lib/output.js'
import { hermesBytecodePath, loadUnoConfig } from './bundle/config.mjs'

const cwd = process.cwd()

const ARGS = defineArgs({
    file: {
        description: 'The stack trace or log to map; standard input when it is not given',
        default: '',
        validate: (value) => !value || existsSync(value) || `File not found: ${value}`,
    },
    sourcemap: {
        description: 'The source map; the one of the native bundle in uno.config.json by default',
        default: () => nativeMapPath(),
    },
})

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

function nativeMapPath() {
    const uno_config = loadUnoConfig(cwd)
    const output = uno_config.bundles?.native?.output
    if (typeof output !== 'string' || output.length === 0) {
        fail(
            '`uno.config.json` must define `bundles.native.output`, or pass `--sourcemap <file>`.',
            {
                code: 'invalid_config',
            },
        )
    }

    const bundle_path = uno_config.bundles.native.hermes ? hermesBytecodePath(output) : output
    return path.join(uno_config.dist, `${bundle_path}.map`)
}

async function main() {
    const args = resolveArgs(
        ARGS,
        parseFlags(ARGS, {
            description:
                "Maps the bundle positions in a stack trace or log back to the sources with the bundle's source map.",
            argv: firstAsFlag(process.argv.slice(2), 'file'),
        }),
    )
    const sourcemap = path.resolve(cwd, args.sourcemap)

    let translate
    try {
        translate = createStackTranslator(cwd, sourcemap)
    } catch (error) {
        fail(error.message, { code: 'invalid_arg', exitCode: 2, arg: 'sourcemap' })
    }

    const input = args.file ? createReadStream(args.file) : process.stdin
    let lines = 0
    await new Promise((resolve, reject) => {
        input.on('error', reject)
        input.on('end', resolve)
        eachLine(input, (line) => {
            lines++
            emit('output', { source: 'symbolicate', stream: 'stdout', text: translate(line) })
        })
    })
    return { sourcemap, lines }
}

run(main)
