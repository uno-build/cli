// The output of every command: NDJSON on stdout, one event per line, for agents and for the TUI.
// Commands never ask, and never print colours or anything that is not an event: when uno runs in a
// terminal, bin/uno.js turns their events into text for people (see tui/lib/print.js), the same lines
// as the log of the TUI. stderr is only for the CLI crashing.
//
//   run(async () => {
//       const args = resolveArgs(ARGS, parseFlags(ARGS, { description: 'Bundles the app.' }))
//       await step('Bundling', () => bundle(args))
//       await exec('xcodebuild', [...], { source: 'xcodebuild' })
//       return { artifact: path }          → the result event
//   })
//
// Events, each { type, ...fields }:
//   step     { id, title, status: 'start' | 'done' | 'fail', parent? } a task that takes a while
//   exec     { command, args, parent? }                          an external command being run
//   artifact { file, size, gzip?, modules?, parent? }            a file written by a step
//   output   { source, stream: 'stdout' | 'stderr', text, parent? } a line of an external tool
//   log      { level, text, stack?, source?: { file, line, column } }  the console of the app
//   info     { text, parent? }                                   a note for whoever reads
//   warn     { text, hint?, parent? }                            something to look at, not fatal
//   url      { kind: 'local' | 'network', url }                  where something is served
//   result   { data }                                            the last event when it went well
//   error    { code, message, hint?, ...details }                the last event when it did not
//
// Exit codes: 0 when it went well (result), 1 when it failed and 2 when it was used wrong, like a
// missing or invalid argument (error). Error codes: usage (a flag that does not exist, or a
// positional argument), missing_arg, invalid_arg, arg_not_applicable, failed (anything a command
// fails with) and internal (a bug of the CLI).
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'

// Where events go; tests swap it with setOutput.
let output = process.stdout
// The id of the enclosing step, if any, attached as parent to events emitted inside it.
const scope = new AsyncLocalStorage()

// Whoever reads the events may stop before the end, like `uno … | head`: then there is nobody to
// tell anything, so the command ends quietly instead of crashing on EPIPE.
process.stdout.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error
    process.exit(process.exitCode ?? 0)
})

export function setOutput(stream) {
    const previous = output
    output = stream
    return previous
}

export function emit(type, fields = {}) {
    const parent = type === 'result' || type === 'error' ? undefined : scope.getStore()
    const event =
        parent && fields.parent === undefined ? { type, ...fields, parent } : { type, ...fields }
    output.write(`${JSON.stringify(event)}\n`)
}

// Announces an external command about to run, with any secrets in hide replaced by ***.
export function emitExec(command, args = [], { hide } = {}) {
    const secrets = (Array.isArray(hide) ? hide : [hide]).filter(Boolean)
    const clean = (value) =>
        secrets.reduce((text, secret) => text.replaceAll(secret, '***'), String(value))
    emit('exec', { command: clean(command), args: args.map(clean) })
}

// Thrown by fail() and turned into an error event and an exit code by run(), so commands stop the
// same way everywhere and tests can catch it instead of the process exiting. details go into the
// event: { code, hint, arg, options, ... }; exitCode is 1, or 2 for the ones of usage.
export class CommandError extends Error {
    constructor(message, { code = 'failed', exitCode = 1, ...details } = {}) {
        super(message)
        this.code = code
        this.exitCode = exitCode
        this.details = details
    }
}

export function fail(message, details) {
    throw new CommandError(message, details)
}

// Thrown to finish early with a result, like --help does with the usage of a command.
export class Done extends Error {
    constructor(data) {
        super('Done')
        this.data = data
    }
}

// Thrown to end with an exit code whose error event is out already, like the one of a command
// that forward ran.
export class Exit extends Error {
    constructor(exitCode) {
        super(`Exit ${exitCode}`)
        this.exitCode = exitCode
    }
}

// Runs a command's main function. What it returns is the result event; a CommandError is the
// error event, and anything else thrown, a bug, is an internal error with its stack.
// After an error the process exits with its code, once stdout is written, whatever is still
// running, like a server or a tool. After a result it ends by itself, once nothing is left.
// Resolves to the exit code; { exit: false } leaves the process running (tests).
export async function run(main, { exit = true } = {}) {
    let exitCode = 0
    try {
        const data = await main()
        emit('result', { data: data ?? null })
    } catch (error) {
        if (error instanceof Done) {
            emit('result', { data: error.data ?? null })
        } else if (error instanceof Exit) {
            exitCode = error.exitCode
        } else if (error instanceof CommandError) {
            emit('error', { code: error.code, message: error.message, ...error.details })
            exitCode = error.exitCode
        } else {
            emit('error', {
                code: 'internal',
                message: error?.message ?? String(error),
                stack: error?.stack,
            })
            exitCode = 1
        }
    }
    if (!exit) return exitCode
    process.exitCode = exitCode
    if (exitCode !== 0) {
        // The callback of a write runs once the ones before it are written.
        await new Promise((resolve) => output.write('', resolve))
        process.exit(exitCode)
    }
    return exitCode
}

let steps = 0

// Runs an async task as a step: start, then done or fail. Errors from the task are rethrown.
export async function step(title, task) {
    // Unique among the steps of the scripts a command forwards, each in its own process.
    const id = `${process.pid}.${++steps}`
    emit('step', { id, title, status: 'start' })
    try {
        const result = await scope.run(id, task)
        emit('step', { id, title, status: 'done' })
        return result
    } catch (error) {
        emit('step', { id, title, status: 'fail' })
        throw error
    }
}

// Splits a stream into lines and calls onLine with each, the last one too when it has no \n.
// A line redrawn with \r, like a progress bar, counts as its last state.
export function eachLine(stream, onLine) {
    let pending = ''
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
        const lines = (pending + chunk).split('\n')
        pending = lines.pop()
        for (const line of lines) onLine(line.split('\r').at(-1))
    })
    stream.on('end', () => {
        if (pending) onLine(pending.split('\r').at(-1))
        pending = ''
    })
}

function writeForwarded(line, event, parent) {
    if (parent && event.parent === undefined) {
        output.write(`${JSON.stringify({ ...event, parent })}\n`)
    } else {
        output.write(`${line}\n`)
    }
}

function runForward(script, args, { cwd, env, failure, parent }) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script, ...args], {
            cwd,
            env,
            stdio: ['inherit', 'pipe', 'inherit'],
        })
        let result = null
        let errorLine = null
        eachLine(child.stdout, (line) => {
            const event = parseEvent(line)
            if (!event) {
                emit('output', {
                    source: 'uno',
                    stream: 'stdout',
                    text: line,
                    ...(parent ? { parent } : {}),
                })
                return
            }
            if (event.type === 'result') result = event.data
            else if (event.type === 'error') errorLine = line
            else writeForwarded(line, event, parent)
        })
        const ignore = () => {}
        process.on('SIGINT', ignore)
        child.on('error', (error) => {
            process.off('SIGINT', ignore)
            reject(error)
        })
        child.on('close', (code, signal) => {
            process.off('SIGINT', ignore)
            if (code === 0) resolve(result)
            else if (errorLine !== null) {
                const exit = new Exit(code ?? 1)
                exit.errorLine = errorLine
                reject(exit)
            } else if (signal)
                reject(
                    new CommandError(`Stopped by ${signal}`, {
                        code: 'interrupted',
                        exitCode: 130,
                    }),
                )
            else reject(new CommandError(failure))
        })
    })
}

// Runs another script of uno, which prints events too, and passes its events on as they come,
// but its result, which it returns, so that the result of the command that runs it is the last
// event. A line that is not an event is an output event of source 'uno'. With title, it wraps the
// child in a step whose id becomes the parent of the child's top-level events. When the script
// fails, its error event is emitted last and this throws Exit with its code; one that ends without
// an error event fails with failure. Ctrl+C reaches both, and this waits for the script to close.
export async function forward(script, args = [], { cwd, env, failure = 'It failed.', title } = {}) {
    const runChild = () => runForward(script, args, { cwd, env, failure, parent: scope.getStore() })
    try {
        return title ? await step(title, runChild) : await runChild()
    } catch (error) {
        if (error instanceof Exit && error.errorLine !== undefined) {
            output.write(`${error.errorLine}\n`)
        }
        throw error
    }
}

// Runs a script like forward, but its result and its error are not its own: it resolves with { result, error }, the
// data of its result event and its error event, either null, for a command that decides what they mean, like one
// that tries each key until one has the app. Its other events go on with passOn, and none does without it, for one
// that asks again and again, like for the status of an upload.
export function scriptResult(script, args = [], { cwd, env, passOn = false } = {}) {
    const parent = scope.getStore()
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] })
        let result = null
        let error = null
        eachLine(child.stdout, (line) => {
            const event = parseEvent(line)
            if (event?.type === 'result') result = event.data
            else if (event?.type === 'error') error = event
            else if (passOn && event) writeForwarded(line, event, parent)
            else if (passOn) {
                emit('output', {
                    source: 'uno',
                    stream: 'stdout',
                    text: line,
                    ...(parent ? { parent } : {}),
                })
            }
        })
        child.on('error', reject)
        child.on('close', (code) =>
            resolve({ result, error: error ?? (code === 0 ? null : { code: 'failed', message: `Exit code ${code}` }) }),
        )
    })
}

// A line of NDJSON as an event, or null when it is not one.
export function parseEvent(line) {
    if (!line.startsWith('{')) return null
    try {
        const event = JSON.parse(line)
        return typeof event?.type === 'string' ? event : null
    } catch {
        return null
    }
}

// Runs an external tool with its output as output events, never on stdout as it is. Resolves to
// { code, signal } once it closed; a tool that could not start rejects. source names the tool in
// the events, its command by default. hide is a secret, like a password, left out of the lines.
// stdin is ignored unless given, e.g. 'inherit'.
export function exec(
    command,
    args = [],
    { source = command, cwd, env, hide, stdin = 'ignore' } = {},
) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, env, stdio: [stdin, 'pipe', 'pipe'] })
        const onLine = (stream) => (line) => {
            const text = hide ? line.replaceAll(hide, '***') : line
            emit('output', { source, stream, text })
        }
        eachLine(child.stdout, onLine('stdout'))
        eachLine(child.stderr, onLine('stderr'))
        child.on('error', reject)
        // close, not exit: it waits for the output, which may still be arriving.
        child.on('close', (code, signal) => resolve({ code, signal }))
    })
}
