// Runs the command that shows a native app's console (`uno run --platform ios`, macos, android…) until it closes, with each line
// as a log event. The app, launched with UNO_CDP=true, sends its console and its errors as messages of the Chrome
// DevTools Protocol, each a record of a JSON text sequence (RFC 7464) after RS, anywhere in a line, whose positions of
// the bundle are mapped back to the sources by its source map. The rest of the output is a log event of origin native.
//
// A log event is { time, level, origin, text, stack?, causes?, prefix? }:
//   time     When it happened, in milliseconds since the epoch: in the app, for its messages.
//   level    log, info, warn, error, debug or trace, as console has them. Exceptions and the errors of the runtime are
//            error; the lines of native output are log.
//   origin   console (console.*), exception (thrown and not caught), uno (the runtime) or native (any other line).
//   text     What it says, without its stack.
//   stack    The frames, as { function, file, line, column } at their positions in the sources, counted from 1, or
//            { function, native: true }: of an exception, and of console.trace.
//   causes   The causes of an exception, each { text, stack }.
//   prefix   What the host wrote before the message in its line, like a tag of logcat.
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { CommandError, emit } from '../../lib/output.js'

const RECORD_SEPARATOR = '\x1e'
// A line that ends with it goes on in the next one: hosts whose log cuts long lines, like logcat on
// Android, write them in pieces.
const CONTINUED = '\x1f'

// Resolves to { ended, logs, errors } once the command closes: ended is closed, when the app or the command ended by
// itself, stopped, by Ctrl+C, which also reaches the command and closes the app, or timeout; logs and errors count the
// log events and those of level error. Options:
//   failureHint  Takes the stderr of the command when it fails and returns what to do about it, or undefined.
//   stop         Closes the app, for timeout and exitOnError; by default SIGINT to the command, as Ctrl+C does.
//   timeout      Seconds after which it closes the app.
//   exitOnError  Closes the app on its first error, and rejects with an app_error error that has its log event.
//   crashed      Resolves, once the app closed by itself, to the log event of its crash, or undefined when it did
//                not crash.
//   appLine      Takes each line of the output of the command and returns the line of the app in it, or undefined
//                when it is not of the app, like a line of logcat of another process; by default, the line itself.
//   failed       Takes the exit status of the command, once it closed by itself, and says whether it failed; by
//                default, any status but 0.
//   terminal     Runs the command in a terminal of its own, through script, for a command that holds its output back
//                otherwise, as the Python of lldb does when it writes to a pipe. Its stderr goes apart, through fd 3,
//                and the terminal ends its lines with \r, which go. Ctrl+C does not reach it there: it, timeout and
//                exitOnError close the terminal with SIGTERM, which closes the command with SIGHUP, unless stop.
// It rejects with a launch_failed error when the command fails by itself.
export function runNativeConsole(
    cwd,
    command,
    args,
    env,
    { failureHint, stop, timeout, exitOnError, crashed, appLine, failed = Boolean, terminal } = {},
) {
    const toEvent = createMessageReader(cwd)
    return new Promise((resolve, reject) => {
        const [file, file_args, stdio] = terminal
            ? [
                  'script',
                  ['-q', '/dev/null', 'sh', '-c', 'exec "$@" 2>&3', 'sh', command, ...args],
                  ['ignore', 'pipe', 'pipe', 'pipe'],
              ]
            : [command, args, ['ignore', 'pipe', 'pipe']]
        const child = spawn(file, file_args, { cwd, env, stdio })
        // What script says goes with the stderr of the command.
        const stderr_streams = terminal ? [child.stderr, child.stdio[3]] : [child.stderr]
        const counts = { logs: 0, errors: 0 }
        let ended = 'closed'
        let app_error
        const stopApp = () => (stop ? stop() : child.kill(terminal ? 'SIGTERM' : 'SIGINT'))

        const onLine = (line) => {
            const event = toEvent(line)
            if (!event) return
            emit('log', event)
            counts.logs++
            if (event.level !== 'error') return
            counts.errors++
            if (exitOnError && !app_error) {
                app_error = event
                stopApp()
            }
        }
        const toLine = terminal ? (line) => line.replace(/\r+$/, '') : (line) => line
        readLines(child.stdout, onLine, appLine ? (line) => appLine(toLine(line)) : toLine)
        let stderr = ''
        for (const stream of stderr_streams) {
            readLines(stream, onLine)
            stream.on('data', (data) => (stderr = (stderr + data).slice(-65536)))
        }

        // Closing the app with Ctrl+C is how it is meant to end, so it is not a failure, whatever the command exits
        // with; this waits for it to close instead of ending first.
        const onInterrupt = () => {
            if (ended !== 'closed') return
            ended = 'stopped'
            if (terminal) stopApp()
        }
        process.on('SIGINT', onInterrupt)
        const timer =
            timeout &&
            setTimeout(() => {
                ended = 'timeout'
                stopApp()
            }, timeout * 1000)

        child.on('error', (error) =>
            reject(new CommandError(`Failed to run ${command}: ${error.message}`)),
        )
        child.on('close', (status, signal) => onClose(status, signal).catch(reject))
        const onClose = async (status, signal) => {
            clearTimeout(timer)
            process.off('SIGINT', onInterrupt)
            // Whatever the command exits with: devicectl exits with 0 or 1 when the app crashes.
            const crash = ended === 'closed' && !app_error && (await crashed?.())
            if (crash) {
                emit('log', crash)
                counts.logs++
                counts.errors++
                if (exitOnError) app_error = crash
            }
            if (app_error) {
                reject(
                    new CommandError(`The app had an error: ${app_error.text}`, {
                        code: 'app_error',
                        log: app_error,
                        ...counts,
                    }),
                )
            } else if (ended !== 'closed' || status === 0 || (!signal && !failed(status)) || crash) {
                resolve({ ended, ...counts })
            } else {
                const hint = failureHint?.(stderr)
                reject(
                    new CommandError(`${path.basename(command)} failed with ${signal ?? `exit code ${status}`}.`, {
                        code: 'launch_failed',
                        ...(hint ? { hint } : {}),
                        ...(stderr.trim() ? { output: stderr.trim() } : {}),
                    }),
                )
            }
        }
    })
}

// Calls onLine with each line of the stream that toLine keeps, as toLine returns it; the pieces of a line, each but the
// last ending in CONTINUED, go as one.
function readLines(input, onLine, toLine = (line) => line) {
    let pending = ''
    let pieces = ''
    const take = (raw) => {
        const line = toLine(raw)
        if (line === undefined) return
        if (line.endsWith(CONTINUED)) {
            pieces += line.slice(0, -CONTINUED.length)
            return
        }
        onLine(pieces + line)
        pieces = ''
    }
    input.setEncoding('utf8')
    input.on('data', (chunk) => {
        const lines = (pending + chunk).split('\n')
        pending = lines.pop()
        for (const line of lines) take(line)
    })
    input.on('end', () => {
        if (pending || pieces) take(pending)
    })
}

// The log event of each line, or undefined for one that says nothing: an empty line, or a message that is not shown.
// The frames of the bundle have the scriptId "1" and the name the app evaluates it with as their url, relative to the
// project, like dist/bundle/app.js, whose source map is next to it.
export function createMessageReader(cwd) {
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
                emit('warn', {
                    text: `Source map of ${url} not available (${error.message}); its positions are those of the bundle.`,
                })
                source_maps.set(url, undefined)
            }
        }
        return source_maps.get(url)
    }

    // A frame at its position in the sources, counted from 1, when the source map has it.
    function frame({ functionName, scriptId, url, lineNumber, columnNumber }) {
        if (lineNumber < 0) return { function: functionName, native: true }
        const entry =
            scriptId === '1' ? sourceMap(url)?.findEntry(lineNumber, columnNumber) : undefined
        if (!entry?.originalSource) {
            return {
                function: functionName,
                file: url,
                line: lineNumber + 1,
                column: columnNumber + 1,
            }
        }
        return {
            function: functionName,
            file: path.relative(cwd, path.resolve(cwd, path.dirname(url), entry.originalSource)),
            line: entry.originalLine + 1,
            column: entry.originalColumn + 1,
        }
    }

    const stack = (stack_trace) => (stack_trace ? stack_trace.callFrames.map(frame) : undefined)

    // A value as consoles write it: a string as it is, and the other values by their description.
    function valueText(object) {
        return object.description ?? ('value' in object ? String(object.value) : object.type)
    }

    function errorText(name, message) {
        return name === null ? message : `${name}: ${message}`
    }

    // Runtime.exceptionRevoked says nothing, since a line already written cannot be taken back.
    function message({ method, params }) {
        if (method === 'Runtime.consoleAPICalled') {
            const level = params.type === 'warning' ? 'warn' : params.type
            return {
                time: params.timestamp,
                level,
                origin: 'console',
                text: params.args.map(valueText).join(' '),
                ...(level === 'trace' ? { stack: stack(params.stackTrace) } : {}),
            }
        }
        if (method === 'Runtime.exceptionThrown') {
            const { text, exception, stackTrace, exceptionMetaData } = params.exceptionDetails
            const { name, message, causes = [] } = exceptionMetaData
            // The description of an Error is its stack with the positions of the bundle, so it takes its frames
            // instead.
            const thrown = name === null ? valueText(exception) : errorText(name, message)
            return {
                time: params.timestamp,
                level: 'error',
                origin: 'exception',
                text: `${text} ${thrown}`,
                ...(name === null ? {} : { stack: stack(stackTrace) }),
                ...(causes.length > 0
                    ? {
                          causes: causes.map((cause) => ({
                              text: errorText(cause.name, cause.message),
                              stack: stack(cause.stackTrace),
                          })),
                      }
                    : {}),
            }
        }
        if (method === 'Log.entryAdded') {
            return {
                time: params.entry.timestamp,
                level: 'error',
                origin: 'uno',
                text: params.entry.text,
            }
        }
        return undefined
    }

    return (raw) => {
        // The pseudo-terminal of simctl ends its lines with \r too.
        const line = raw.replace(/\r$/, '')
        const record_start = line.indexOf(RECORD_SEPARATOR)
        if (record_start === -1) {
            return line.trim() === ''
                ? undefined
                : { time: Date.now(), level: 'log', origin: 'native', text: line }
        }
        let record
        try {
            record = JSON.parse(line.slice(record_start + 1))
        } catch {
            // A record cut short, which the line shows as it is.
            return { time: Date.now(), level: 'log', origin: 'native', text: line }
        }
        const event = message(record)
        if (!event) return undefined
        const prefix = line.slice(0, record_start).trim()
        return prefix ? { ...event, prefix } : event
    }
}
