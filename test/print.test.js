import { symbols } from '../tui/lib/symbols.js'
// The events of the commands as text for a terminal, for uno run by hand (see tui/lib/print.js).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createPrinter, lineText, useColor } from '../tui/lib/print.js'
import { line } from '../tui/lib/events.js'

// Prints the events, as NDJSON lines, and returns what it wrote.
function printed(events, { args = ['bundle'], color = false } = {}) {
    let out = ''
    const printLine = createPrinter({ args, cwd: '/project', color, write: (text) => (out += text) })
    for (const event of events) printLine(typeof event === 'string' ? event : JSON.stringify(event))
    return out
}

describe('useColor', () => {
    test('not with NO_COLOR, without a terminal nor on a dumb one', () => {
        assert.equal(useColor({ env: { NO_COLOR: '1' }, tty: true }), false)
        assert.equal(useColor({ env: {}, tty: false }), false)
        assert.equal(useColor({ env: { TERM: 'dumb' }, tty: true }), false)
        assert.equal(useColor({ env: {}, tty: true }), true)
    })
})

describe('lineText', () => {
    test('is the text alone without colours', () => {
        assert.equal(lineText(line('success', '✔ ', { text: 'Done', bold: true }), false), '✔ Done')
    })

    test('keeps the colour of the terminal for text, and the basic colours of ANSI for the rest', () => {
        assert.equal(lineText(line('out', 'text'), true), 'text')
        assert.equal(lineText(line('error', 'boom'), true), '\x1b[31mboom\x1b[0m')
        assert.equal(lineText(line('note', 'hint'), true), '\x1b[2mhint\x1b[0m')
        assert.equal(lineText(line('out', { text: 'Title', bold: true }), true), '\x1b[1mTitle\x1b[0m')
        assert.equal(lineText(line('out', { text: 'https://uno.build', href: 'https://uno.build' }), true), '\x1b[36mhttps://uno.build\x1b[0m')
    })
})

describe('createPrinter', () => {
    test('doctor groups checks with counts, without repeating the ready platforms', () => {
        const checks = [
            { platform: 'android', label: 'Android SDK', passed: true },
            { platform: 'android', label: 'adb', passed: true },
            { platform: 'ios', label: 'macOS', passed: true },
        ]
        const events = [{ type: 'result', data: { checks, ready: ['android', 'ios'] } }]
        const args = ['doctor']
        assert.equal(printed(events, { args }), 'Android  2/2\n  - Android SDK\n  - adb\n\niOS  1/1\n  - macOS\n')
        const color = printed(events, { args, color: true })
        assert.ok(color.startsWith('\x1b[1mAndroid\x1b[0m  \x1b[32m2/2\x1b[0m\n'))
        assert.ok(color.includes('\x1b[32m  - adb\x1b[0m\n'))
    })

    test('doctor shows a hint directly below a failed check and still lists the ready platform', () => {
        const checks = [
            { platform: 'android', label: 'adb', passed: true },
            { platform: 'android', label: 'JDK 17–24 · Gradle 8.14', passed: false },
            { platform: 'ios', label: 'Xcode', passed: true },
        ]
        const events = [{ type: 'error', code: 'not_ready', message: 'Some checks failed for android.', checks, ready: ['ios'] }]
        const args = ['doctor']
        assert.equal(printed(events, { args }), [
            'Android  1/2',
            '  - adb',
            '  - JDK 17–24 · Gradle 8.14',
            '    Install a compatible JDK or set JAVA_HOME to one.',
            '',
            'iOS  1/1',
            '  - Xcode',
            '',
        ].join('\n'))
        const color = printed(events, { args, color: true })
        assert.ok(color.includes('\x1b[31m1/2\x1b[0m'))
        assert.ok(color.includes('\x1b[31m  - JDK 17–24 · Gradle 8.14\x1b[0m\n'))
        assert.ok(color.includes('\x1b[2m    Install a compatible JDK'))
    })

    test('uno create ends with commands for the actual project folder', () => {
        const events = [{ type: 'result', data: { title: 'My Game', dir: '/project/My Game' } }]
        const args = ['create']
        const ending = "\n\nOpen your project folder and launch the uno TUI\n\n  $ cd 'My Game'\n  $ uno\n"
        assert.ok(printed(events, { args }).endsWith(ending))
        assert.ok(printed(events, { args, color: true }).endsWith(ending.replaceAll('$', '\x1b[2m$\x1b[0m')))
    })

    test('a step is a line as it starts and one as it ends, with what goes on inside it further in', () => {
        const out = printed([
            { type: 'step', id: '1', title: 'Bundling', status: 'start' },
            { type: 'info', text: 'Inside', parent: '1' },
            { type: 'step', id: '2', title: 'Nested', status: 'start', parent: '1' },
            { type: 'step', id: '2', title: 'Nested', status: 'done', parent: '1' },
            { type: 'step', id: '1', title: 'Bundling', status: 'done' },
        ])
        const lines = out.trimEnd().split('\n').map((text) => text.replace(/  \d+ ms$/, ''))
        assert.deepEqual(lines, [`${symbols.pending} Bundling`, '  Inside', `  ${symbols.pending} Nested`, `  ${symbols.success} Nested`, `${symbols.success} Bundling`])
    })

    test('in colour, a step that ends right after it starts goes over its line', () => {
        const out = printed(
            [
                { type: 'step', id: '1', title: 'Copying', status: 'start' },
                { type: 'step', id: '1', title: 'Copying', status: 'done' },
            ],
            { color: true },
        )
        assert.equal(out.split('\x1b[1A\r\x1b[2K').length, 2)
    })

    test('a result is the lines of its command, and an error its message and hint', () => {
        assert.equal(printed([{ type: 'result', data: { version: '1.0.0' } }], { args: ['--version'] }), 'version  1.0.0\n')
        assert.equal(
            printed([{ type: 'error', code: 'failed', message: 'It broke.', hint: 'Fix it.' }]),
            `${symbols.failure} It broke.\n  Fix it.\n  code  failed\n`,
        )
    })

    test('a line that is not an event is printed as it is', () => {
        assert.equal(printed(['plain text']), 'plain text\n')
    })
})
