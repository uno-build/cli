// Runs the command that shows a native app's console (`uno run ios`, macos, android…). The app, launched with
// UNO_CDP=true, sends its console and its errors as messages of the Chrome DevTools Protocol, each a record of a JSON
// text sequence (RFC 7464) after RS, anywhere in a line. They are shown as text, with the positions of the bundle mapped
// back to the sources by its source map, and the rest of the output as it is, each line after its time.
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { ansi, colorize } from './shared.mjs'

const RECORD_SEPARATOR = '\x1e'
// A line that ends with it goes on in the next one: hosts whose log cuts long lines, like logcat on
// Android, write them in pieces.
const CONTINUED_LINE = '\x1f\n'
const COLORS = { warn: ansi.yellow, error: ansi.red }

// failureHint, when given, takes the stderr of the command when it fails and returns a line that
// says what to do about it, or undefined.
export function runNativeConsole(cwd, command, args, env, { failureHint } = {}) {
    const render = createMessageRenderer(cwd)
    const transform = (line) => {
        const record_start = line.indexOf(RECORD_SEPARATOR)
        if (record_start === -1) {
            return line === '' ? line : `${timeText(Date.now())} ${line}`
        }
        const message = JSON.parse(line.slice(record_start + 1))
        const text = render(message)
        if (text === undefined) {
            return undefined
        }
        // The messages carry the time they happened in the app, which Log.entryAdded keeps in its entry.
        const time = message.params.timestamp ?? message.params.entry.timestamp
        return `${timeText(time)} ${line.slice(0, record_start)}${text}`
    }
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    pipeLines(child.stdout, process.stdout, transform)
    pipeLines(child.stderr, process.stderr, transform)
    let stderr = ''
    child.stderr.on('data', (data) => (stderr = (stderr + data).slice(-65536)))
    // Ctrl+C also reaches the child, which closes the app; wait for it to exit instead of dying first.
    // Closing the app that way is how it is meant to end, so it is not a failure, whatever the
    // child exits with.
    let interrupted = false
    process.on('SIGINT', () => (interrupted = true))
    child.on('close', (status) => {
        if (interrupted) process.exit(0)
        const hint = status ? failureHint?.(stderr) : undefined
        if (hint) console.error(`\n${colorize(hint, ansi.yellow)}\n`)
        process.exit(status ?? 0)
    })
}

// A time in milliseconds since the epoch as hh:mm:ss.mmm of the local time, dimmed.
function timeText(time) {
    const date = new Date(time)
    const pad = (value, length = 2) => String(value).padStart(length, '0')
    return colorize(
        `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`,
        ansi.dim,
    )
}

// The text of each message, as the runtime writes it without UNO_CDP, with the frames at their positions in the
// sources. The frames of the bundle have the scriptId "1" and the name the app evaluates it with as their url, relative
// to the project, like dist/bundle/app.js, whose source map is next to it.
function createMessageRenderer(cwd) {
    const source_maps = new Map()

    function sourceMap(url) {
        if (!source_maps.has(url)) {
            try {
                source_maps.set(
                    url,
                    new SourceMap(
                        JSON.parse(readFileSync(path.resolve(cwd, `${url}.map`), 'utf8')),
                    ),
                )
            } catch (error) {
                console.error(
                    colorize(
                        `Source map of ${url} not available (${error.message}); showing its positions.`,
                        ansi.dim,
                    ),
                )
                source_maps.set(url, undefined)
            }
        }
        return source_maps.get(url)
    }

    // A frame as engines write it, with its line and column counted from 1.
    function frameText({ functionName, scriptId, url, lineNumber, columnNumber }) {
        if (lineNumber < 0) {
            return `\n    at ${functionName} (native)`
        }
        const entry =
            scriptId === '1' ? sourceMap(url)?.findEntry(lineNumber, columnNumber) : undefined
        if (!entry?.originalSource) {
            return `\n    at ${functionName} (${url}:${lineNumber + 1}:${columnNumber + 1})`
        }
        const source = path.relative(
            cwd,
            path.resolve(cwd, path.dirname(url), entry.originalSource),
        )
        return `\n    at ${functionName} (${source}:${entry.originalLine + 1}:${entry.originalColumn + 1})`
    }

    function stackText(stack_trace) {
        return stack_trace ? stack_trace.callFrames.map(frameText).join('') : ''
    }

    // A value as consoles write it: a string as it is, and the other values by their description.
    function valueText(object) {
        return object.description ?? ('value' in object ? String(object.value) : object.type)
    }

    function errorText(name, message) {
        return name === null ? message : `${name}: ${message}`
    }

    // Runtime.exceptionRevoked has no text, since a line already written cannot be taken back.
    return ({ method, params }) => {
        if (method === 'Runtime.consoleAPICalled') {
            const name = params.type === 'warning' ? 'warn' : params.type
            const words = params.args.map(valueText)
            const text = [`[js][console][${name}]`, ...words].join(' ')
            const output = name === 'trace' ? text + stackText(params.stackTrace) : text
            return COLORS[name] ? colorize(output, COLORS[name]) : output
        }
        if (method === 'Runtime.exceptionThrown') {
            const { text, exception, stackTrace, exceptionMetaData } = params.exceptionDetails
            const { name, message, causes = [] } = exceptionMetaData
            // The description of an Error is its stack with the positions of the bundle, so it takes its frames instead.
            const thrown =
                name === null
                    ? valueText(exception)
                    : errorText(name, message) + stackText(stackTrace)
            const caused_by = causes.map(
                (cause) =>
                    `\nCaused by: ${errorText(cause.name, cause.message)}${stackText(cause.stackTrace)}`,
            )
            return colorize(`[js][error] ${text} ${thrown}${caused_by.join('')}`, ansi.red)
        }
        if (method === 'Log.entryAdded') {
            return colorize(`[uno][error] ${params.entry.text}`, ansi.red)
        }
        return undefined
    }
}

// Writes each line of the input after `transform`, which leaves out the lines it returns undefined for. The pieces of a
// line, each but the last ending in CONTINUED_LINE, go as one.
export function pipeLines(input, output, transform) {
    let pending = ''
    input.setEncoding('utf8')
    input.on('data', (chunk) => {
        const lines = (pending + chunk).replaceAll(CONTINUED_LINE, '').split('\n')
        pending = lines.pop()
        for (const line of lines) {
            const text = transform(line)
            if (text !== undefined) {
                output.write(`${text}\n`)
            }
        }
    })
    input.on('end', () => {
        const text = pending && transform(pending)
        if (text) {
            output.write(text)
        }
    })
}
