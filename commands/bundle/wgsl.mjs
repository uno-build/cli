import path from 'node:path'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const WGSL_MARKER = /^\/\*\s*wgsl\s*\*\/$/

function minifyWgsl(source) {
    let without_comments = ''

    for (let index = 0; index < source.length;) {
        if (source[index] === '/' && source[index + 1] === '/') {
            without_comments += ' '
            index += 2

            while (index < source.length && source[index] !== '\n') {
                index += 1
            }

            continue
        }

        if (source[index] === '/' && source[index + 1] === '*') {
            without_comments += ' '
            index += 2
            let depth = 1

            while (index < source.length && depth > 0) {
                if (source[index] === '/' && source[index + 1] === '*') {
                    depth += 1
                    index += 2
                } else if (source[index] === '*' && source[index + 1] === '/') {
                    depth -= 1
                    index += 2
                } else {
                    index += 1
                }
            }

            if (depth > 0) {
                throw new Error('Unterminated WGSL block comment.')
            }

            continue
        }

        without_comments += source[index]
        index += 1
    }

    return without_comments
        .replace(/\s+/g, ' ')
        .replace(/\s*([{}()[\],;:])\s*/g, '$1')
        .replace(/@\s+/g, '@')
        .replace(/\s*->\s*/g, '->')
}

function scriptKind(file_path) {
    if (file_path.endsWith('.tsx')) {
        return ts.ScriptKind.TSX
    }

    if (file_path.endsWith('.ts') || file_path.endsWith('.mts') || file_path.endsWith('.cts')) {
        return ts.ScriptKind.TS
    }

    if (file_path.endsWith('.jsx')) {
        return ts.ScriptKind.JSX
    }

    return ts.ScriptKind.JS
}

function loader(file_path) {
    if (file_path.endsWith('.tsx')) {
        return 'tsx'
    }

    if (file_path.endsWith('.ts') || file_path.endsWith('.mts') || file_path.endsWith('.cts')) {
        return 'ts'
    }

    if (file_path.endsWith('.jsx')) {
        return 'jsx'
    }

    return 'js'
}

export function transformWgslTemplates(source, file_path) {
    if (!/\/\*\s*wgsl\s*\*\//.test(source)) {
        return source
    }

    const source_file = ts.createSourceFile(
        file_path,
        source,
        ts.ScriptTarget.Latest,
        true,
        scriptKind(file_path),
    )
    const replacements = []

    function visit(node) {
        if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
            const comments = ts.getTrailingCommentRanges(source, node.pos)
            const marker = comments?.at(-1)

            if (
                !marker ||
                !WGSL_MARKER.test(source.slice(marker.pos, marker.end)) ||
                source.slice(marker.end, node.getStart(source_file)).trim()
            ) {
                ts.forEachChild(node, visit)
                return
            }

            let text

            if (ts.isNoSubstitutionTemplateLiteral(node)) {
                text = JSON.stringify(minifyWgsl(node.text).trim())
            } else {
                const fragments = [node.head, ...node.templateSpans.map((span) => span.literal)]
                const minified_fragments = fragments.map((fragment) => minifyWgsl(fragment.text))
                minified_fragments[0] = minified_fragments[0].trimStart()
                minified_fragments[minified_fragments.length - 1] =
                    minified_fragments[minified_fragments.length - 1].trimEnd()
                text = JSON.stringify(minified_fragments[0])

                for (let index = 0; index < node.templateSpans.length; index += 1) {
                    const expression = node.templateSpans[index].expression
                    text +=
                        `+(${source.slice(expression.getStart(source_file), expression.getEnd())})+` +
                        JSON.stringify(minified_fragments[index + 1])
                }
            }

            const start = marker.pos
            const end = node.getEnd()
            const line_count = source.slice(start, end).split('\n').length - 1
            const replacement_line_count = text.split('\n').length - 1
            replacements.push({
                start,
                end,
                text: `${text}/*${'\n'.repeat(line_count - replacement_line_count)}*/`,
            })
        }

        ts.forEachChild(node, visit)
    }

    visit(source_file)

    for (let index = replacements.length - 1; index >= 0; index -= 1) {
        const replacement = replacements[index]
        source =
            source.slice(0, replacement.start) + replacement.text + source.slice(replacement.end)
    }

    return source
}

export function createWgslMinifyPlugin() {
    return {
        name: 'wgsl-minify',
        setup(esbuild) {
            esbuild.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
                if (args.path.includes(`${path.sep}node_modules${path.sep}`)) {
                    return undefined
                }

                const source = await readFile(args.path, 'utf8')

                return {
                    contents: transformWgslTemplates(source, args.path),
                    loader: loader(args.path),
                    resolveDir: path.dirname(args.path),
                }
            })
        },
    }
}
