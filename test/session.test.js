// The commands the TUI runs, each with its log, in the session, whoever runs them: runUno, for what
// the TUI asks, and the runner, for what runs and builds.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { Runner, runUno } from '../tui/runner.js'
import { session, summaryOf } from '../tui/session.js'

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
        assert.deepEqual(texts(last().lines).slice(0, 2), ['$ uno devices --platform web', `✖ ${last().error.message}`])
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
        assert.equal(summaryOf(['build', '--certificate-path', '/Users/me/.uno/dist.p12', '--title', 'My Game']), 'dist.p12 My Game')
    })
})
