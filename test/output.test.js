import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
    CommandError,
    Done,
    Exit,
    emit,
    emitExec,
    exec,
    fail,
    forward,
    parseEvent,
    run,
    scriptResult,
    setOutput,
    step,
} from '../lib/output.js'
import { fakeStdout } from './helpers.js'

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

describe('emit', () => {
    test('writes one JSON object per line, with its type first', async () => {
        const stdout = fakeStdout()
        const previous = setOutput(stdout)
        emit('info', { text: 'hello' })
        emit('url', { kind: 'local', url: 'http://localhost:8080' })
        setOutput(previous)
        assert.equal(
            stdout.output,
            '{"type":"info","text":"hello"}\n{"type":"url","kind":"local","url":"http://localhost:8080"}\n',
        )
    })
})

describe('run', () => {
    test('what main returns is the result event, and the code is 0', async () => {
        let code
        const out = await events(async () => {
            code = await run(async () => ({ dir: '/tmp/game' }), { exit: false })
        })
        assert.deepEqual(out, [{ type: 'result', data: { dir: '/tmp/game' } }])
        assert.equal(code, 0)
    })

    test('a main that returns nothing has a result of null', async () => {
        const out = await events(() => run(async () => {}, { exit: false }))
        assert.deepEqual(out, [{ type: 'result', data: null }])
    })

    test('Done finishes early with its data as the result', async () => {
        const out = await events(() =>
            run(
                async () => {
                    throw new Done({ usage: true })
                },
                { exit: false },
            ),
        )
        assert.deepEqual(out, [{ type: 'result', data: { usage: true } }])
    })

    test('fail is the error event with its details, and code 1', async () => {
        let code
        const out = await events(async () => {
            code = await run(async () => fail('No Xcode', { hint: 'Install it' }), { exit: false })
        })
        assert.deepEqual(out, [
            { type: 'error', code: 'failed', message: 'No Xcode', hint: 'Install it' },
        ])
        assert.equal(code, 1)
    })

    test('a usage error keeps its code and exit code', async () => {
        let code
        const out = await events(async () => {
            code = await run(
                async () => {
                    throw new CommandError('--name is required', {
                        code: 'missing_arg',
                        exitCode: 2,
                        arg: 'name',
                    })
                },
                { exit: false },
            )
        })
        assert.deepEqual(out, [
            { type: 'error', code: 'missing_arg', message: '--name is required', arg: 'name' },
        ])
        assert.equal(code, 2)
    })

    test('Exit ends with its code and no event of its own', async () => {
        let code
        const out = await events(async () => {
            code = await run(
                async () => {
                    throw new Exit(3)
                },
                { exit: false },
            )
        })
        assert.deepEqual(out, [])
        assert.equal(code, 3)
    })

    test('anything else thrown is an internal error with its stack', async () => {
        const out = await events(() =>
            run(
                async () => {
                    throw new TypeError('x is undefined')
                },
                { exit: false },
            ),
        )
        assert.equal(out.length, 1)
        assert.equal(out[0].type, 'error')
        assert.equal(out[0].code, 'internal')
        assert.equal(out[0].message, 'x is undefined')
        assert.match(out[0].stack, /TypeError/)
    })
})

describe('step', () => {
    test('is start and done around the task, and returns what it returns', async () => {
        let value
        const out = await events(async () => {
            value = await step('Copying template', async () => 42)
        })
        assert.equal(value, 42)
        assert.deepEqual(
            out.map(({ title, status }) => [title, status]),
            [
                ['Copying template', 'start'],
                ['Copying template', 'done'],
            ],
        )
        assert.equal(out[0].id, out[1].id)
    })

    test('is fail when the task throws, which it rethrows', async () => {
        const out = await events(async () => {
            await assert.rejects(
                step('Installing', async () => {
                    throw new Error('npm')
                }),
                /npm/,
            )
        })
        assert.deepEqual(
            out.map(({ status }) => status),
            ['start', 'fail'],
        )
    })

    test('each step has an id of its own', async () => {
        const out = await events(async () => {
            await step('One', async () => {})
            await step('Two', async () => {})
        })
        assert.notEqual(out[0].id, out[2].id)
    })

    test('nested steps and events inside a step carry its id as parent', async () => {
        const out = await events(async () => {
            await step('Outer', async () => {
                emit('info', { text: 'note' })
                await step('Inner', async () => {
                    emitExec('xcodebuild', ['-scheme', 'App', '-p', 's3cret'], { hide: 's3cret' })
                })
            })
        })
        const outer = out[0].id
        const inner = out[2].id
        assert.equal(out[0].parent, undefined)
        assert.deepEqual(out[1], { type: 'info', text: 'note', parent: outer })
        assert.equal(out[2].parent, outer)
        assert.deepEqual(out[3], {
            type: 'exec',
            command: 'xcodebuild',
            args: ['-scheme', 'App', '-p', '***'],
            parent: inner,
        })
        assert.equal(out[4].parent, outer)
        assert.equal(out[5].parent, undefined)
    })
})

describe('exec', () => {
    test('passes each line of the tool as an output event, and resolves to its code', async () => {
        let result
        const out = await events(async () => {
            result = await exec(
                process.execPath,
                ['-e', 'console.log("one\\ntwo"); console.error("oops"); process.exit(3)'],
                { source: 'node' },
            )
        })
        assert.deepEqual(result, { code: 3, signal: null })
        assert.deepEqual(
            out.filter((event) => event.stream === 'stdout').map((event) => event.text),
            ['one', 'two'],
        )
        assert.deepEqual(
            out.find((event) => event.stream === 'stderr'),
            {
                type: 'output',
                source: 'node',
                stream: 'stderr',
                text: 'oops',
            },
        )
    })

    test('a line redrawn with \\r is its last state, and hide leaves a secret out', async () => {
        const out = await events(() =>
            exec(process.execPath, ['-e', 'process.stdout.write("10%\\r100% s3cret")'], {
                hide: 's3cret',
            }),
        )
        assert.deepEqual(
            out.map((event) => event.text),
            ['100% ***'],
        )
    })
})

describe('forward', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uno-forward-'))
    after(() => rmSync(dir, { recursive: true, force: true }))
    const OUTPUT = pathToFileURL(join(import.meta.dirname, '../lib/output.js')).href

    // A script of uno: runs main with run(), as a command does.
    function script(name, main) {
        const path = join(dir, `${name}.mjs`)
        writeFileSync(
            path,
            `import { emit, fail, run, step } from ${JSON.stringify(OUTPUT)}\nrun(async () => {\n${main}\n})\n`,
        )
        return path
    }

    test('passes the events on, but the result, which it returns', async () => {
        const path = script('ok', `await step('Bundling', async () => {})\nreturn { bundles: 2 }`)
        let result
        const out = await events(async () => {
            result = await forward(path)
        })
        assert.deepEqual(result, { bundles: 2 })
        assert.deepEqual(
            out.map((event) => [event.type, event.status]),
            [
                ['step', 'start'],
                ['step', 'done'],
            ],
        )
    })

    test('a script that prints text has it as output events of source uno', async () => {
        const path = script('text', `console.log('plain text')`)
        const out = await events(() => forward(path))
        assert.deepEqual(out, [
            { type: 'output', source: 'uno', stream: 'stdout', text: 'plain text' },
        ])
    })

    test('a failed script has its error passed on, and throws Exit with its code', async () => {
        const path = script('fails', `fail('No SDK', { code: 'missing_arg', exitCode: 2 })`)
        let error
        const out = await events(async () => {
            error = await forward(path).catch((thrown) => thrown)
        })
        assert.ok(error instanceof Exit)
        assert.equal(error.exitCode, 2)
        assert.deepEqual(out, [{ type: 'error', code: 'missing_arg', message: 'No SDK' }])
    })

    test('a script that ends badly without an error event fails with failure', async () => {
        const path = script('crash', `process.exit(4)`)
        const out = await events(async () => {
            await assert.rejects(forward(path, [], { failure: 'The bundle failed.' }), (error) => {
                assert.ok(error instanceof CommandError)
                assert.equal(error.message, 'The bundle failed.')
                return true
            })
        })
        assert.deepEqual(out, [])
    })

    test('with title, wraps the child in a parent step and preserves nested parents', async () => {
        const grandchild = script('grandchild', `await step('Leaf', async () => {})`)
        const child = script(
            'child',
            `const { forward } = await import(${JSON.stringify(OUTPUT)})
             await forward(${JSON.stringify(grandchild)}, [], { title: 'Middle' })
             return { ok: true }`,
        )
        let result
        const out = await events(async () => {
            result = await forward(child, [], { title: 'Top' })
        })
        assert.deepEqual(result, { ok: true })
        const [topStart, midStart, leafStart, leafDone, midDone, topDone] = out
        assert.deepEqual(
            out.map((event) => [event.title, event.status]),
            [
                ['Top', 'start'],
                ['Middle', 'start'],
                ['Leaf', 'start'],
                ['Leaf', 'done'],
                ['Middle', 'done'],
                ['Top', 'done'],
            ],
        )
        assert.equal(topStart.parent, undefined)
        assert.equal(midStart.parent, topStart.id)
        assert.equal(leafStart.parent, midStart.id)
        assert.equal(leafDone.parent, midStart.id)
        assert.equal(midDone.parent, topStart.id)
        assert.equal(topDone.parent, undefined)
    })

    test('with title, emits the parent step failure before the child error event', async () => {
        const path = script('fails-titled', `fail('Broken build', { code: 'build_failed' })`)
        let error
        const out = await events(async () => {
            error = await forward(path, [], { title: 'Building' }).catch((thrown) => thrown)
        })
        assert.ok(error instanceof Exit)
        assert.deepEqual(
            out.map((event) => [event.type, event.status ?? event.code]),
            [
                ['step', 'start'],
                ['step', 'fail'],
                ['error', 'build_failed'],
            ],
        )
    })

    test('scriptResult with passOn attaches the enclosing step as parent', async () => {
        const path = script('sub', `emit('info', { text: 'from child' })\nreturn { n: 1 }`)
        const out = await events(async () => {
            await step('Asking', () => scriptResult(path, [], { passOn: true }))
        })
        assert.equal(out[1].type, 'info')
        assert.equal(out[1].text, 'from child')
        assert.equal(out[1].parent, out[0].id)
    })
})

describe('parseEvent', () => {
    test('is the event of a line of NDJSON', () => {
        assert.deepEqual(parseEvent('{"type":"info","text":"hi"}'), { type: 'info', text: 'hi' })
    })

    test('is null for text, JSON that is not an object with a type, or broken JSON', () => {
        assert.equal(parseEvent('✔ Copying template'), null)
        assert.equal(parseEvent('{"text":"no type"}'), null)
        assert.equal(parseEvent('{broken'), null)
        assert.equal(parseEvent('[1,2]'), null)
    })
})
