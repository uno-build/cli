import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spinner } from '../lib/spinner.js'

// Collects what the spinner writes; isTTY decides between animating and plain lines.
function fakeStream(isTTY) {
    return {
        isTTY,
        output: '',
        write(text) {
            this.output += text
        },
    }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe('spinner', () => {
    test('returns the result of the task', async () => {
        const stream = fakeStream(false)
        assert.equal(await spinner('Working', async () => 42, { stream }), 42)
    })

    test('rethrows the error of the task', async () => {
        const stream = fakeStream(false)
        await assert.rejects(
            spinner(
                'Working',
                async () => {
                    throw new Error('boom')
                },
                { stream },
            ),
            /boom/,
        )
    })

    test('silent writes nothing', async () => {
        const stream = fakeStream(true)
        assert.equal(await spinner('Working', async () => 'ok', { silent: true, stream }), 'ok')
        assert.equal(stream.output, '')
    })

    test('without a terminal, writes plain lines', async () => {
        const stream = fakeStream(false)
        await spinner('Working', async () => {}, { stream })
        assert.equal(stream.output, '       Working…\n    ✔  Working\n')
    })

    test('done replaces the ✔ line', async () => {
        const plain = fakeStream(false)
        await spinner('Working', async () => {}, { done: 'Finished', stream: plain })
        assert.equal(plain.output, '       Working…\nFinished\n')

        const terminal = fakeStream(true)
        await spinner('Working', async () => {}, { done: 'Finished', stream: terminal })
        assert.ok(terminal.output.endsWith('\r\x1b[2KFinished\n'))
    })

    test('without a terminal, a failure ends with ✖', async () => {
        const stream = fakeStream(false)
        await assert.rejects(
            spinner(
                'Working',
                async () => {
                    throw new Error('boom')
                },
                { stream },
            ),
        )
        assert.equal(stream.output, '       Working…\n    ✖  Working\n')
    })

    test('with a terminal, animates on one line and ends with ✔', async () => {
        const stream = fakeStream(true)
        await spinner('Working', () => wait(200), { stream })
        const frames = stream.output.split('\r\x1b[2K').filter(Boolean)
        assert.ok(frames.length > 2, `only ${frames.length} frames`)
        assert.ok(frames.slice(0, -1).every((frame) => frame.endsWith('  Working…')))
        assert.equal(frames.at(-1), '    ✔  Working\n')
    })

    test('with a terminal, a failure ends with ✖', async () => {
        const stream = fakeStream(true)
        await assert.rejects(
            spinner(
                'Working',
                async () => {
                    throw new Error('boom')
                },
                { stream },
            ),
        )
        assert.ok(stream.output.endsWith('    ✖  Working\n'))
    })

    test('stops animating after the task ends', async () => {
        const stream = fakeStream(true)
        await spinner('Working', async () => {}, { stream })
        const length = stream.output.length
        await wait(200)
        assert.equal(stream.output.length, length)
    })
})
