import { symbols } from '../tui/lib/symbols.js'
// The commands the TUI runs, each with its log, in the session, whoever runs them: runUno, for what
// the TUI asks, and the runner, for what runs and builds.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Command, Runner, runUno } from '../tui/lib/runner.js'
import { session, summaryOf } from '../tui/lib/session.js'

const texts = (lines) => lines.map((line) => line.plain)
const last = () => session.commands.at(-1)

describe('runUno', () => {
    test('resolves with the result, and its command goes in the session, with its log', async () => {
        const { data, warnings } = await runUno(['--version'])
        assert.equal(typeof data.version, 'string')
        assert.deepEqual(warnings, [])
        assert.equal(last().status, 'exited')
        assert.equal(last().text, 'uno --version')
        // Its result, all of it, under it.
        assert.deepEqual(texts(last().lines), ['$ uno --version', `version  ${data.version}`])
        assert.ok(last().ended >= last().started)
    })

    test('rejects with the message of the error event, which the log of its command shows', async () => {
        await assert.rejects(runUno(['devices', '--platform', 'web']), (error) => {
            assert.match(error.message, /^Invalid platform: web/)
            assert.equal(error.event.type, 'error')
            return true
        })
        assert.equal(last().status, 'failed')
        assert.equal(last().code, 2)
        assert.deepEqual(texts(last().lines).slice(0, 2), ['$ uno devices --platform web', `${symbols.failure} ${last().error.message}`])
    })
})

describe('Runner', () => {
    // Starts a target and resolves with it once it ended.
    const run = (target) => {
        const runner = new Runner(process.cwd())
        return new Promise((resolve) => {
            runner.on('change', () => {
                const shown = runner.targets.get(target.key)
                if (!shown.command && shown.status !== 'running') resolve(shown)
            })
            runner.start(target)
        })
    }

    test('runs what goes before and its own command in one log, and each in the session', async () => {
        const before = session.commands.length
        const target = await run({ key: 'a', args: ['--version'], before: [['-v']] })
        assert.equal(target.status, 'exited')
        const version = target.commands[0].result.version
        assert.deepEqual(texts(target.lines), ['$ uno -v', `version  ${version}`, '$ uno --version', `version  ${version}`, 'Exited'])
        const commands = session.commands.slice(before)
        assert.deepEqual(commands.map((command) => command.text), ['uno -v', 'uno --version'])
        // The same lines, not copies.
        assert.equal(target.lines[2], commands[1].lines[0])
    })

    test('keeps what else the target is given, and the commands of its last run, in order', async () => {
        const target = await run({ key: 'd', type: 'Site', answers: { platform: 'web' }, args: ['--version'], before: [['-v']] })
        assert.equal(target.type, 'Site')
        assert.deepEqual(target.answers, { platform: 'web' })
        assert.deepEqual(
            target.commands.map((command) => command.text),
            ['uno -v', 'uno --version'],
        )
        assert.equal(target.commands.at(-1).step, null)
    })

    test('stops at a command that fails, without running the rest', async () => {
        const before = session.commands.length
        const target = await run({ key: 'b', args: ['--version'], before: [['devices', '--platform', 'web']] })
        assert.equal(target.status, 'failed')
        assert.equal(texts(target.lines)[0], '$ uno devices --platform web')
        assert.ok(!texts(target.lines).includes('$ uno --version'))
        assert.deepEqual(session.commands.slice(before).map((command) => command.status), ['failed'])
    })
})

describe('nested step tree guides', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uno-tree-'))
    after(() => rmSync(dir, { recursive: true, force: true }))
    const OUTPUT = pathToFileURL(join(import.meta.dirname, '../lib/output.js')).href

    test('draws and updates tree guides live as nested steps and exec commands arrive', async () => {
        // Run a real forwarded bundle via uno build --platform web? Better: test a deep 3-level tree via forward().
        const leaf = join(dir, 'leaf.mjs')
        const mid = join(dir, 'mid.mjs')
        const top = join(dir, 'top.mjs')
        writeFileSync(
            leaf,
            `import { emit, emitExec, run, step } from ${JSON.stringify(OUTPUT)}
             run(async () => {
                 await step('Bundling src/main.ts for native with esbuild', async () => {
                     emit('artifact', {
                         file: ${JSON.stringify(join(dir, 'dist/native.js'))},
                         size: 4096,
                         gzip: 1024,
                         modules: [
                             { name: 'three', size: 3072 },
                             { name: 'app', size: 1024 },
                         ],
                     })
                 })
                 await step('Compiling to Hermes', async () => {
                     emitExec('hermesc', ['-O', ${JSON.stringify(join(dir, 'dist/native.js'))}])
                     emit('artifact', {
                         file: ${JSON.stringify(join(dir, 'dist/native.hbc'))},
                         size: 8192,
                         gzip: 2048,
                     })
                 })
             })\n`,
        )
        writeFileSync(
            mid,
            `import { emit, emitExec, forward, run, step } from ${JSON.stringify(OUTPUT)}
             run(async () => {
                 await forward(${JSON.stringify(leaf)})
                 await step('Using uno.xcframework 0.9.0', async () => {
                     emit('info', { text: '~/.uno/runtime/0.9.0/ios/uno.xcframework' })
                 })
                 await step('Compiling with Xcode', async () => {
                     emitExec('xcodebuild', ['-scheme', 'App'])
                 })
             })\n`,
        )
        writeFileSync(
            top,
            `import { emitExec, forward, run, step } from ${JSON.stringify(OUTPUT)}
             run(async () => {
                 await forward(${JSON.stringify(mid)})
                 await step('Installing on iPhone 16 Pro', async () => {
                     emitExec('xcrun', ['simctl', 'install', 'UDID', ${JSON.stringify(join(dir, 'dist/App.app'))}])
                 })
                 await step('Launching com.example.game', async () => {
                     emitExec('xcrun', ['simctl', 'launch', 'UDID', 'com.example.game'])
                 })
                 return null
             })\n`,
        )
        const { spawnSync } = await import('node:child_process')
        const result = spawnSync(process.execPath, [top], { cwd: dir, encoding: 'utf8' })
        assert.equal(result.status, 0, result.stderr)
        const rawLines = result.stdout.trim().split('\n')
        const command = new Command({ args: ['run', '--platform', 'ios'], cwd: dir })

        // Feed events one by one, checking that early └─ branches promote to ├─ when a sibling arrives.
        let sawInitialHermesBranch = false
        for (const raw of rawLines) {
            command.ingest(raw)
            if (texts(command.lines).some((line) => line === '└─ $ hermesc -O dist/native.js')) {
                sawInitialHermesBranch = true
            }
        }
        assert.ok(sawInitialHermesBranch)
        assert.equal(command.step, 'Launching com.example.game')

        // Strip variable durations (e.g. "  12 ms") to assert exact tree structure and guides.
        const normalized = texts(command.lines).map((line) => line.replace(/  \d+(?:\.\d+)? (?:ms|s)$/, ''))
        assert.deepEqual(normalized, [
            `${symbols.success} Bundling src/main.ts for native with esbuild`,
            '└─ dist/native.js  4.0 KB (1.0 KB gzip)',
            '   ├─ three  3.0 KB  75.0%',
            '   └─ app    1.0 KB  25.0%',
            `${symbols.success} Compiling to Hermes`,
            '├─ $ hermesc -O dist/native.js',
            '└─ dist/native.hbc  8.0 KB (2.0 KB gzip)',
            `${symbols.success} Using uno.xcframework 0.9.0`,
            '└─ ~/.uno/runtime/0.9.0/ios/uno.xcframework',
            `${symbols.success} Compiling with Xcode`,
            '└─ $ xcodebuild -scheme App',
            `${symbols.success} Installing on iPhone 16 Pro`,
            '└─ $ xcrun simctl install UDID dist/App.app',
            `${symbols.success} Launching com.example.game`,
            '└─ $ xcrun simctl launch UDID com.example.game',
        ])
    })
})

describe('summaryOf', () => {
    test('is the words and the values of the flags, without the command', () => {
        assert.equal(
            summaryOf(['credentials', '--platform', 'ios', '--type', 'certificate', '--action', 'list']),
            'ios certificate list',
        )
    })

    test('a flag without a value, or true, is its name; false and empty are left out', () => {
        assert.equal(summaryOf(['submit', '--wait', '--release', 'true', '--offline', 'false', '--team', '']), 'wait release')
        assert.equal(summaryOf(['credentials', '--all']), 'all')
    })

    test('a path is its name, and a value with spaces stays whole', () => {
        assert.equal(summaryOf(['build', '--identity-p12', '/Users/me/secret/dist.p12', '--title', 'My Game']), 'dist.p12 My Game')
    })
})
