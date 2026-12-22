import { symbols } from '../tui/lib/symbols.js'
// The events of the commands as the lines of the logs of the TUI.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { durationText, eventLines, execLine, line, resultLines, splitUrls, stepLine, treeLine } from '../tui/lib/events.js'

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
    test(`is ${symbols.pending} while it runs, ${symbols.success} when done and ${symbols.failure} when it fails`, () => {
        assert.deepEqual(
            ['start', 'done', 'fail'].map((status) => {
                const shown = stepLine({ title: 'Bundling', status })
                return [shown.kind, text(shown)]
            }),
            [
                ['note', `${symbols.pending} Bundling`],
                ['success', `${symbols.success} Bundling`],
                ['error', `${symbols.failure} Bundling`],
            ],
        )
    })

    test('a step that ended says how long it took', () => {
        assert.equal(text(stepLine({ title: 'Bundling', status: 'done', ms: 38 })), `${symbols.success} Bundling  38 ms`)
        assert.equal(text(stepLine({ title: 'Bundling', status: 'fail', ms: 4200 })), `${symbols.failure} Bundling  4.2 s`)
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
            `${symbols.failure} xcodebuild failed: main.mm:1:1: one`,
            '  main.mm:2:5: two',
            '  line a',
            '  line b',
            '  The whole log is in xcodebuild.log.',
            '  code  build_failed',
        ])
    })

    test('an error hint turns URLs into links without trailing punctuation', () => {
        const [, hint] = eventLines({
            type: 'error',
            code: 'app_missing',
            message: 'App "uno.mygame" not found in Google Play.',
            hint: 'Open Play Console (https://play.google.com/console), then retry.',
        })
        assert.deepEqual(hint.pieces, [
            { text: '  Open Play Console (' },
            { text: 'https://play.google.com/console', href: 'https://play.google.com/console' },
            { text: '), then retry.' },
        ])
        assert.deepEqual(
            splitUrls('Visit https://appstoreconnect.apple.com/apps, then retry.'),
            ['Visit ', { url: 'https://appstoreconnect.apple.com/apps' }, ', then retry.'],
        )
    })

    test('an error says the rest of its fields under it, like the stack of a bug', () => {
        const lines = eventLines({ type: 'error', code: 'internal', message: 'boom', stack: 'Error: boom\n    at x (a.js:1:2)' })
        assert.deepEqual(lines.map(text), [`${symbols.failure} boom`, '  code   internal', '  stack', '    Error: boom', '        at x (a.js:1:2)'])
    })

    test('the errors of Apple, which the message does not say, are all there', () => {
        const lines = eventLines({
            type: 'error',
            code: 'processing_failed',
            message: 'Apple did not take the build.',
            errors: [{ code: 'ITMS-90', message: 'Bad icon' }],
        })
        assert.deepEqual(lines.map(text), [`${symbols.failure} Apple did not take the build.`, '  Bad icon (ITMS-90)', '  code  processing_failed'])
    })

    test('the output of a tool says the tool', () => {
        const [shown] = eventLines({ type: 'output', source: 'xcodebuild', stream: 'stderr', text: 'Build succeeded' })
        assert.equal(text(shown), 'xcodebuild Build succeeded')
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

    test('a url is a link to it', () => {
        const [shown] = eventLines({ type: 'url', kind: 'local', url: 'http://localhost:8000' })
        assert.deepEqual(shown.pieces, [{ text: 'http://localhost:8000', href: 'http://localhost:8000' }])
    })

    test('an exec event shows the full command with cwd and home paths shortened and spaces quoted', () => {
        const [shown] = eventLines(
            {
                type: 'exec',
                command: join(homedir(), 'bin/tool'),
                args: [
                    '-project',
                    '/game/platforms/ios/App.xcodeproj',
                    '-Puno.config=/game/uno.config.json',
                    '-name',
                    'My Game',
                ],
            },
            '/game',
        )
        assert.equal(shown.kind, 'command')
        assert.equal(
            text(shown),
            "$ ~/bin/tool -project platforms/ios/App.xcodeproj -Puno.config=uno.config.json -name 'My Game'",
        )
    })

    test('an artifact event highlights the file and indents its module breakdown beneath it', () => {
        const lines = eventLines(
            {
                type: 'artifact',
                file: '/game/dist/bundle/native.js',
                size: 4096,
                gzip: 1024,
                modules: [
                    { name: 'three', size: 3072 },
                    { name: 'app', size: 1024 },
                ],
            },
            '/game',
        )
        assert.deepEqual(lines.map(text), [
            'dist/bundle/native.js  4.0 KB (1.0 KB gzip)',
            '├─ three  3.0 KB  75.0%',
            '└─ app    1.0 KB  25.0%',
        ])
        assert.equal(lines[0].pieces[0].fg, '#F4F4F8')
    })

    test('parent is not shown as an extra field on info or warn events', () => {
        const info = eventLines({ type: 'info', text: 'Apple: VALID', parent: '1.1' })
        const warn = eventLines({ type: 'warn', text: 'Careful', hint: 'Fix it', parent: '1.1' })
        assert.deepEqual(info.map(text), ['Apple: VALID'])
        assert.deepEqual(warn.map(text), ['! Careful', '  Fix it'])
    })
})

describe('treeLine', () => {
    test('prefixes branches and continuation lines for nested items', () => {
        const item = execLine({ command: 'hermesc', args: ['-O'] })
        assert.equal(text(treeLine(item, [], false)), '├─ $ hermesc -O')
        assert.equal(text(treeLine(item, [], true)), '└─ $ hermesc -O')
        assert.equal(text(treeLine(item, [false, true], true)), '│     └─ $ hermesc -O')
        assert.equal(text(treeLine(line('note', '  hint'), [false], false, true)), '│  │    hint')
        assert.equal(text(treeLine(line('note', '  hint'), [true], true, true)), '        hint')
    })
})

describe('resultLines', () => {
    test('a bundle says each platform it bundled, and under it the whole result, with sizes in KB too', () => {
        const lines = resultLines(
            ['bundle', '--platform', 'web'],
            {
                platform: 'web',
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
            `${symbols.success} Bundled web  src/main.ts`,
            '  platform  web',
            '  bundles',
            '    - platform  web',
            '      entry     /game/src/main.ts',
            '      files',
            '        - file  /game/dist/web.js',
            '          size  4300  4.2 KB',
            '          gzip  2048  2.0 KB',
        ])
    })

    test('uno create says the title of what it created, and where', () => {
        const [shown] = resultLines(['create'], { title: 'My Game', dir: '/work/my-game', id: 'com.mycompany.mygame' }, '/work')
        assert.equal(text(shown), `${symbols.success} Created My Game in my-game`)
    })

    test('a run says how it ended', () => {
        const [shown] = resultLines(['run'], { ended: 'timeout', logs: 3, errors: 1 }, '/game')
        assert.equal(text(shown), 'Timed out · 3 logs, 1 errors')
    })

    test('a list of credentials says how many, and every field of each', () => {
        const lines = resultLines(
            ['credentials', '--platform', 'ios', '--type', 'api-key', '--action', 'list'],
            { apiKeys: [{ id: 'k1', keyId: 'A', team: null, paths: ['/a', '/b'] }, { id: 'k2', keyId: 'B', team: 'T' }] },
            '/game',
        )
        assert.deepEqual(lines.map(text), [
            `${symbols.success} 2 App Store Connect API keys`,
            '  - id     k1',
            '    keyId  A',
            '    team   null',
            '    paths  /a, /b',
            '  - id     k2',
            '    keyId  B',
            '    team   T',
        ])
        assert.deepEqual(resultLines(['credentials', '--type', 'profile', '--action', 'list'], { profiles: [] }, '/').map(text), [
            '0 provisioning profiles',
        ])
    })

    test('the builds of App Store Connect are all there, with what Apple says of each', () => {
        const lines = resultLines(
            ['submit', '--platform', 'ios', '--action', 'list'],
            { app: { name: 'Game' }, builds: [{ version: '1.0', testflight: { internal: 'IN_BETA_TESTING' }, appStore: null }] },
            '/game',
        )
        assert.deepEqual(lines.map(text), [
            `${symbols.success} 1 build of Game in App Store Connect`,
            '  app',
            '    name  Game',
            '  builds',
            '    - version     1.0',
            '      testflight',
            '        internal  IN_BETA_TESTING',
            '      appStore    null',
        ])
    })

    test('the releases of Google Play say how many, of which app', () => {
        const lines = resultLines(
            ['submit', '--platform', 'android', '--action', 'list'],
            { app: { packageName: 'com.example.game' }, releases: [{ track: 'internal' }, { track: 'production' }], versionCodes: [] },
            '/game',
        )
        assert.equal(text(lines[0]), `${symbols.success} 2 releases of com.example.game in Google Play`)
    })

    test('an .aab uploaded to Google Play says its app, its version code and where it is', () => {
        const lines = resultLines(
            ['submit', '--platform', 'android', '--action', 'upload'],
            {
                app: { packageName: 'com.example.game' },
                aab: '/game/dist/build/android/game.aab',
                versionCode: '9',
                track: 'internal',
                message: 'It is in internal testing: its testers get it in minutes.',
            },
            '/game',
        )
        assert.deepEqual(lines.slice(0, 2).map(text), [
            `${symbols.success} Uploaded dist/build/android/game.aab  com.example.game (9)`,
            '  It is in internal testing: its testers get it in minutes.',
        ])
    })

    test('devices are a line each, with all they say, and nothing more under them', () => {
        const lines = resultLines(
            ['devices'],
            { devices: [{ platform: 'ios', type: 'iPhone', kind: 'simulator', os: '17.0', booted: true, udid: 'U1', name: 'iPhone 11' }] },
            '/',
        )
        assert.deepEqual(lines.map(text), ['iPhone 11  ios, iPhone, simulator, 17.0, booted  U1'])
    })

    test('a command it does not know, or a result of another shape, shows the whole result', () => {
        assert.deepEqual(resultLines(['symbolicate'], { lines: 2 }, '/game').map(text), ['lines  2'])
        assert.deepEqual(resultLines(['bundle'], { other: true }, '/game').map(text), ['other  true'])
        assert.deepEqual(resultLines(['run'], null, '/game'), [])
    })
})

describe('durationText', () => {
    test('is ms under a second, s with a decimal under a minute, and min and s after', () => {
        assert.deepEqual([38, 999, 1000, 4240, 59_940, 125_000].map(durationText), ['38 ms', '999 ms', '1.0 s', '4.2 s', '59.9 s', '2 min 5 s'])
    })
})
