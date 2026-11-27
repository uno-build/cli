// The events of the commands as the lines of the logs of the TUI.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { durationText, eventLines, line, resultLines, stepLine } from '../tui/events.js'

const text = (shown) => shown.pieces.map((piece) => piece.text).join('')

describe('line', () => {
    test('takes texts and pieces, and leaves out the empty ones', () => {
        assert.deepEqual(line('out', 'a', { text: '' }, null, { text: 'b', bold: true }), {
            kind: 'out',
            pieces: [{ text: 'a' }, { text: 'b', bold: true }],
        })
    })
})

describe('stepLine', () => {
    test('is … while it runs, ✔ when done and ✖ when it fails', () => {
        assert.deepEqual(
            ['start', 'done', 'fail'].map((status) => {
                const shown = stepLine({ title: 'Bundling', status })
                return [shown.kind, text(shown)]
            }),
            [
                ['note', '… Bundling'],
                ['success', '✔ Bundling'],
                ['error', '✖ Bundling'],
            ],
        )
    })

    test('a step that ended says how long it took', () => {
        assert.equal(text(stepLine({ title: 'Bundling', status: 'done', ms: 38 })), '✔ Bundling  38 ms')
        assert.equal(text(stepLine({ title: 'Bundling', status: 'fail', ms: 4200 })), '✖ Bundling  4.2 s')
    })
})

describe('eventLines', () => {
    test('a log has its level, and its stack and causes under it', () => {
        const lines = eventLines({
            type: 'log',
            level: 'error',
            origin: 'exception',
            text: 'Uncaught Error: boom',
            stack: [{ function: 'play', file: 'src/game.ts', line: 7, column: 3 }],
            causes: [{ text: 'TypeError: inner', stack: [{ function: 'tick', native: true }] }],
        })
        assert.deepEqual(
            lines.map((shown) => [shown.kind, text(shown)]),
            [
                ['error', 'error Uncaught Error: boom'],
                ['error', '    at play (src/game.ts:7:3)'],
                ['error', '  Caused by: TypeError: inner'],
                ['error', '    at tick (native)'],
            ],
        )
    })

    test('a plain log has no level, and its time first', () => {
        const [shown] = eventLines({
            type: 'log',
            level: 'log',
            text: 'hi',
            time: 1_700_000_000_000,
        })
        assert.match(text(shown), /^\d\d:\d\d:\d\d\.\d{3} hi$/)
    })

    test('an error has its other errors, output, failed checks and hint', () => {
        const lines = eventLines({
            type: 'error',
            code: 'build_failed',
            message: 'xcodebuild failed: main.mm:1:1: one',
            errors: [{ text: 'one' }, { text: 'two', file: 'main.mm', line: 2, column: 5 }],
            output: 'line a\nline b',
            hint: 'The whole log is in xcodebuild.log.',
        })
        assert.deepEqual(lines.map(text), [
            '✖ xcodebuild failed: main.mm:1:1: one',
            '  main.mm:2:5: two',
            '  line a',
            '  line b',
            '  The whole log is in xcodebuild.log.',
        ])
    })

    test('a missing argument lists its options', () => {
        const lines = eventLines({
            type: 'error',
            code: 'missing_arg',
            message: '--device is required',
            options: [{ value: 'A1', label: 'iPhone' }, { value: 'B2' }],
        })
        assert.equal(text(lines[1]), '  Options: A1 (iPhone), B2')
    })

    test('a url on the network says it is not a secure context', () => {
        const [shown] = eventLines({
            type: 'url',
            kind: 'network',
            url: 'http://10.0.0.2:8000',
            secure: false,
        })
        assert.match(text(shown), /^http:\/\/10\.0\.0\.2:8000 +\(network, without WebGPU/)
    })
})

describe('resultLines', () => {
    test('a bundle lists its files with their sizes, from the folder of the project', () => {
        const lines = resultLines(
            'bundle',
            {
                bundles: [
                    {
                        platform: 'web',
                        entry: '/game/src/main.ts',
                        files: [{ file: '/game/dist/web.js', size: 4300, gzip: 2048 }],
                    },
                ],
            },
            '/game',
        )
        assert.deepEqual(lines.map(text), [
            'web  src/main.ts',
            '  dist/web.js    4.2 KB  2.0 KB gzip',
        ])
    })

    test('uno create says the title of what it created, and where', () => {
        const [shown] = resultLines('create', { title: 'My Game', dir: '/work/my-game', id: 'com.mycompany.mygame' }, '/work')
        assert.equal(text(shown), '✔ Created My Game in my-game')
    })

    test('a run says how it ended', () => {
        const [shown] = resultLines('run', { ended: 'timeout', logs: 3, errors: 1 }, '/game')
        assert.equal(text(shown), 'Timed out · 3 logs, 1 errors')
    })

    test('a command it does not know, or a result of another shape, shows nothing', () => {
        assert.deepEqual(resultLines('symbolicate', { lines: 2 }, '/game'), [])
        assert.deepEqual(resultLines('bundle', { other: true }, '/game'), [])
    })
})

describe('durationText', () => {
    test('is ms under a second, s with a decimal under a minute, and min and s after', () => {
        assert.deepEqual([38, 999, 1000, 4240, 59_940, 125_000].map(durationText), ['38 ms', '999 ms', '1.0 s', '4.2 s', '59.9 s', '2 min 5 s'])
    })
})
