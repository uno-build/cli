// The events of the commands as text for a terminal, for uno run by hand (see tui/print.js).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { colorDepth, createPrinter, lineText } from '../tui/print.js'
import { line } from '../tui/events.js'

// Prints the events, as NDJSON lines, and returns what it wrote.
function printed(events, { args = ['bundle'], depth = 0 } = {}) {
    let out = ''
    const printLine = createPrinter({ args, cwd: '/project', depth, write: (text) => (out += text) })
    for (const event of events) printLine(typeof event === 'string' ? event : JSON.stringify(event))
    return out
}

describe('colorDepth', () => {
    test('none with NO_COLOR, without a terminal and on a dumb one', () => {
        assert.equal(colorDepth({ env: { NO_COLOR: '1' }, tty: true }), 0)
        assert.equal(colorDepth({ env: {}, tty: false }), 0)
        assert.equal(colorDepth({ env: { TERM: 'dumb' }, tty: true }), 0)
    })

    test('24 bits when COLORTERM says so, and else 256 colours', () => {
        assert.equal(colorDepth({ env: { COLORTERM: 'truecolor' }, tty: true }), 24)
        assert.equal(colorDepth({ env: {}, tty: true }), 8)
    })
})

describe('lineText', () => {
    test('is the text alone without colours', () => {
        assert.equal(lineText(line('success', '✔ ', { text: 'Done', bold: true }), 0), '✔ Done')
    })

    test('paints each piece, in the colour of its kind when it has none', () => {
        const text = lineText(line('error', 'boom'), 24)
        assert.match(text, /^\x1b\[38;2;\d+;\d+;\d+mboom\x1b\[0m$/)
        assert.match(lineText(line('error', 'boom'), 8), /^\x1b\[38;5;\d+mboom\x1b\[0m$/)
    })
})

describe('createPrinter', () => {
    test('a step is a line as it starts and one as it ends, with what goes on inside it further in', () => {
        const out = printed([
            { type: 'step', id: '1', title: 'Bundling', status: 'start' },
            { type: 'info', text: 'Inside', parent: '1' },
            { type: 'step', id: '2', title: 'Nested', status: 'start', parent: '1' },
            { type: 'step', id: '2', title: 'Nested', status: 'done', parent: '1' },
            { type: 'step', id: '1', title: 'Bundling', status: 'done' },
        ])
        const lines = out.trimEnd().split('\n').map((text) => text.replace(/  \d+ ms$/, ''))
        assert.deepEqual(lines, ['… Bundling', '  Inside', '  … Nested', '  ✔ Nested', '✔ Bundling'])
    })

    test('in colour, a step that ends right after it starts goes over its line', () => {
        const out = printed(
            [
                { type: 'step', id: '1', title: 'Copying', status: 'start' },
                { type: 'step', id: '1', title: 'Copying', status: 'done' },
            ],
            { depth: 8 },
        )
        assert.equal(out.split('\x1b[1A\r\x1b[2K').length, 2)
    })

    test('a result is the lines of its command, and an error its message and hint', () => {
        assert.equal(printed([{ type: 'result', data: { version: '1.0.0' } }], { args: ['--version'] }), 'version  1.0.0\n')
        assert.equal(
            printed([{ type: 'error', code: 'failed', message: 'It broke.', hint: 'Fix it.' }]),
            '✖ It broke.\n  Fix it.\n  code  failed\n',
        )
    })

    test('a line that is not an event is printed as it is', () => {
        assert.equal(printed(['plain text']), 'plain text\n')
    })
})
