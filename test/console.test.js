// The console of a native app as log events: the CDP messages of the runtime, with their positions
// mapped to the sources, the native lines, and how runNativeConsole ends.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMessageReader, runNativeConsole } from '../commands/bundle/console.mjs'
import { CommandError, setOutput } from '../lib/output.js'
import { fakeStdout } from './helpers.js'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uno-console-')))
after(() => rmSync(dir, { recursive: true, force: true }))
// A bundle whose first column comes from line 7, column 3 of src/game.ts.
mkdirSync(join(dir, 'dist'))
writeFileSync(
    join(dir, 'dist/app.js.map'),
    JSON.stringify({ version: 3, sources: ['../src/game.ts'], names: [], mappings: 'AAMEA' }),
)

const RS = '\x1e'
const record = (message) => `${RS}${JSON.stringify(message)}`
const bundleFrame = {
    functionName: 'play',
    scriptId: '1',
    url: 'dist/app.js',
    lineNumber: 0,
    columnNumber: 0,
}

// Runs fn with the events going to a fake stdout, and returns them parsed.
async function events(fn) {
    const stdout = fakeStdout()
    const previous = setOutput(stdout)
    try {
        await fn()
    } finally {
        setOutput(previous)
    }
    return stdout.output
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
}

describe('createMessageReader', () => {
    const read = createMessageReader(dir)

    test('a console call is a log event of origin console, with its level', () => {
        const event = read(
            record({
                method: 'Runtime.consoleAPICalled',
                params: {
                    type: 'warning',
                    timestamp: 1000,
                    args: [
                        { type: 'string', value: 'low fps' },
                        { type: 'number', value: 12, description: '12' },
                    ],
                },
            }),
        )
        assert.deepEqual(event, {
            time: 1000,
            level: 'warn',
            origin: 'console',
            text: 'low fps 12',
        })
    })

    test('an exception has its stack and its causes at their positions in the sources', () => {
        const event = read(
            record({
                method: 'Runtime.exceptionThrown',
                params: {
                    timestamp: 2000,
                    exceptionDetails: {
                        text: 'Uncaught',
                        exception: { type: 'object' },
                        stackTrace: { callFrames: [bundleFrame] },
                        exceptionMetaData: {
                            name: 'Error',
                            message: 'boom',
                            causes: [
                                {
                                    name: 'TypeError',
                                    message: 'inner',
                                    stackTrace: {
                                        callFrames: [{ ...bundleFrame, lineNumber: -1 }],
                                    },
                                },
                            ],
                        },
                    },
                },
            }),
        )
        assert.deepEqual(event, {
            time: 2000,
            level: 'error',
            origin: 'exception',
            text: 'Uncaught Error: boom',
            stack: [{ function: 'play', file: 'src/game.ts', line: 7, column: 3 }],
            causes: [{ text: 'TypeError: inner', stack: [{ function: 'play', native: true }] }],
        })
    })

    test('an error of the runtime is of origin uno, and the text before the record its prefix', () => {
        const event = read(
            `I/uno: ${record({ method: 'Log.entryAdded', params: { entry: { timestamp: 3000, text: 'webgpu: device lost' } } })}`,
        )
        assert.deepEqual(event, {
            time: 3000,
            level: 'error',
            origin: 'uno',
            text: 'webgpu: device lost',
            prefix: 'I/uno:',
        })
    })

    test('another line is a log of origin native, without the \\r of a terminal', () => {
        const event = read('[ios][debug] runtime version: 0.4.0\r')
        assert.equal(event.origin, 'native')
        assert.equal(event.level, 'log')
        assert.equal(event.text, '[ios][debug] runtime version: 0.4.0')
    })

    test('empty lines, messages not shown and records cut short', () => {
        assert.equal(read(''), undefined)
        assert.equal(read(record({ method: 'Runtime.exceptionRevoked', params: {} })), undefined)
        assert.equal(read(`${RS}{"method":`).origin, 'native')
    })
})

describe('runNativeConsole', () => {
    // A command that prints the lines given, one each 50 ms, then stays until it is stopped, or
    // exits with code when given.
    function console_(lines, { code } = {}) {
        const script = `
            const lines = ${JSON.stringify(lines)}
            lines.forEach((line, index) => setTimeout(() => console.log(line), index * 50))
            ${code === undefined ? 'setInterval(() => {}, 1000); process.on("SIGINT", () => process.exit(130))' : `setTimeout(() => { console.error('it broke'); process.exit(${code}) }, lines.length * 50 + 50)`}
        `
        return [process.execPath, ['-e', script]]
    }

    const error = record({
        method: 'Log.entryAdded',
        params: { entry: { timestamp: 1, text: 'boom' } },
    })

    test('a native process killed by a signal fails the launch', { skip: process.platform === 'win32' }, async () => {
        await assert.rejects(
            runNativeConsole(dir, process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")'], process.env),
            { code: 'launch_failed', message: /SIGTERM/ },
        )
    })

    test('ends with the command, counting the logs and the errors', async () => {
        let ran
        const out = await events(async () => {
            ran = await runNativeConsole(dir, ...console_(['one', error], { code: 0 }), process.env)
        })
        assert.deepEqual(ran, { ended: 'closed', logs: 3, errors: 1 })
        assert.deepEqual(
            out.map((event) => event.text),
            ['one', 'boom', 'it broke'],
        )
    })

    test('timeout closes the app, which is no failure', async () => {
        let ran
        await events(async () => {
            ran = await runNativeConsole(dir, ...console_(['one']), process.env, { timeout: 0.3 })
        })
        assert.deepEqual(ran, { ended: 'timeout', logs: 1, errors: 0 })
    })

    test('exitOnError closes the app on its first error, which is an app_error', async () => {
        let stopped = false
        await events(async () => {
            await assert.rejects(
                runNativeConsole(dir, ...console_(['one', error, 'two']), process.env, {
                    exitOnError: true,
                    timeout: 5,
                }),
                (thrown) => {
                    assert.ok(thrown instanceof CommandError)
                    assert.equal(thrown.code, 'app_error')
                    assert.equal(thrown.details.log.text, 'boom')
                    stopped = true
                    return true
                },
            )
        })
        assert.ok(stopped)
    })

    test('a command that fails by itself is a launch_failed error with its stderr and hint', async () => {
        await events(async () => {
            await assert.rejects(
                runNativeConsole(dir, ...console_([], { code: 3 }), process.env, {
                    failureHint: (stderr) => (stderr.includes('broke') ? 'Fix it.' : undefined),
                }),
                (thrown) => {
                    assert.equal(thrown.code, 'launch_failed')
                    assert.equal(thrown.details.hint, 'Fix it.')
                    assert.equal(thrown.details.output, 'it broke')
                    return true
                },
            )
        })
    })
})
