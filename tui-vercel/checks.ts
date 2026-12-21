import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createTestApp } from 'tui'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createUpdate } from './components/UpdateBanner.ts'
import { createQRCode } from './components/QRCode.ts'
import { createLog } from './components/LogView.ts'
import { createSelection } from './components/Selectable.ts'
import { createWelcome } from './screens/Welcome.ts'
import { palette, theme } from '../tui/theme.js'
import { createView } from './app.ts'
import { Command } from '../tui/runner.js'
import { ARGS as RUN_ARGS } from '../commands/run/args.mjs'
import { setImmediate } from 'node:timers/promises'
import { demoProject, openProject, type LogLine } from './state/project.ts'

function setup(t: TestContext) {
    const copies: string[] = []
    const project = demoProject(() => refresh())
    t.after(() => project.close())
    const view = createView(
        project,
        () => {},
        (value) => copies.push(value),
    )
    const app = createTestApp({ ...view.options, columns: 80, rows: 24 })
    function refresh() {
        view.invalidate()
        app.frame.redraw()
        app.settle()
    }
    function click(label: string) {
        const pos = app.find(label)
        assert.ok(pos, label)
        app.click(pos.x, pos.y)
    }
    function drag(x: number, y: number, endX: number, endY: number) {
        app.input('\x1b[<0;' + (x + 1) + ';' + (y + 1) + 'M')
        for (const action of ['32;', '0;']) {
            app.input(
                '\x1b[<' + action + (endX + 1) + ';' + (endY + 1) + (action === '0;' ? 'm' : 'M'),
            )
        }
    }
    return { app, project, copies, refresh, click, drag, lines: project.targets[0].lines }
}

test('mouse and keyboard select targets, trap focus in the dialog and stop each run independently', (t) => {
    const { app, project, click } = setup(t)
    app.press('down')
    const ios = app.screen().findIndex((s) => s.trimStart().startsWith('• iOS'))
    app.click(app.screen()[ios].indexOf('Run'), ios)
    assert.ok(app.find('Simulate output for iPhone 16?'))
    click('Build')
    assert.ok(app.find('Simulate output for iPhone 16?'))
    app.press('escape')
    assert.equal(project.targets[1].status, 'idle')
    app.press('r')
    app.press('enter')
    assert.equal(project.targets[1].status, 'running')
    assert.ok(app.find('#05001'))
    click('Pixel 9')
    app.press('r')
    app.press('enter')
    assert.equal(project.commands.filter((c) => c.running).length, 2)
    const android = app
        .screen()
        .findIndex((s) => s.trimStart().includes(' Android ') && s.includes('Stop'))
    app.click(app.screen()[android].indexOf('Stop'), android)
    assert.equal(project.targets[2].status, 'stopped')
    assert.equal(project.targets[1].status, 'running')
})

test('5,000-line logs stay anchored on eviction until End resumes following', (t) => {
    const { app, lines, refresh } = setup(t)
    assert.ok(app.find('#05000'))
    assert.equal(lines.length, 5000)
    const last = app.find('#05000')!
    app.wheel(last.x, last.y, 'up')
    assert.ok(app.find('paused'))
    const before = app.find('#04997')
    assert.ok(before)
    lines.shift()
    lines.push(line('newest'))
    refresh()
    assert.deepEqual(app.find('#04997'), before)
    assert.equal(app.find('newest'), null)
    app.focus('log-web')
    app.press('home')
    assert.ok(app.find('#00002'))
    app.press('end')
    assert.ok(app.find('newest'))
    lines.push(line('another line'))
    refresh()
    assert.ok(app.find('another line'))
    assert.equal(app.find('paused'), null)
})

function line(plain: string): LogLine {
    return { plain, pieces: [{ text: plain }], kind: 'out' }
}

test('drag copies original Unicode text across wraps and explicit line breaks', (t) => {
    const { app, lines, drag, copies, refresh } = setup(t)
    const value = '漢字 🦊 ' + 'some words '.repeat(6) + 'last'
    lines.splice(0, lines.length, line(value), line('more text'))
    refresh()
    const first = app.find('漢字')!
    const last = app.find('more')!
    drag(last.x + 3, last.y, first.x, first.y)
    assert.ok(app.find('press C to copy'))
    app.press('c')
    assert.deepEqual(copies, [value + '\nmore'])
    assert.ok(app.find('Copied'))
    drag(first.x, first.y, first.x + 2, first.y)
    app.press('escape')
    app.press('c')
    assert.equal(copies.length, 1)
})

test('a replaced step is rewrapped and styled, including after a resize', (t) => {
    const { app, lines, refresh } = setup(t)
    const step = line('starting')
    lines.splice(0, lines.length, step)
    refresh()
    assert.ok(app.find('starting'))
    const href = 'https://uno.build'
    Object.assign(step, {
        plain: 'Done ' + href,
        pieces: [{ text: 'Done ' }, { text: href, href }],
    })
    refresh()
    for (const [columns, rows] of [
        [60, 13],
        [140, 38],
        [80, 24],
    ]) {
        app.resize(columns, rows)
        const link = app.find(href)!
        assert.equal(app.cell(link.x, link.y).link, href)
        app.input('\x1b[<35;' + (link.x + 1) + ';' + (link.y + 1) + 'M')
        assert.equal(app.cell(link.x, link.y).fg, palette.mist.toLowerCase())
        assert.ok(app.find('↑ Logs'))
    }
    app.resize(25, 8)
    assert.ok(app.find('Resize'))
    app.resize(80, 24)
    assert.ok(app.find(href))
})

test('dragging above the log scrolls and includes the newly revealed line in the selection', (t) => {
    const { app, copies, drag, lines, refresh } = setup(t)
    lines.splice(0, lines.length, ...Array.from({ length: 30 }, (_, i) => line('entry ' + (i + 1))))
    refresh()
    const first = app.screen().findIndex((s) => s.includes('entry '))
    const x = app.screen()[first].indexOf('entry ')
    const number = Number(app.screen()[first].match(/entry (\d+)/)![1])
    drag(x + 7, first, x, first - 1)
    app.press('c')
    assert.deepEqual(copies, ['entry ' + (number - 1) + '\nentry ' + number])
    assert.ok(app.find('paused'))
})

function fixture(t: TestContext, welcome = false) {
    const dir = mkdtempSync(join(tmpdir(), 'uno-vercel-'))
    if (!welcome)
        writeFileSync(
            join(dir, 'uno.config.json'),
            JSON.stringify({ title: 'Orbital', dist: 'dist/' }),
        )
    const project = openProject(dir, () => {})
    t.after(async () => {
        await project.close()
        rmSync(dir, { recursive: true, force: true })
    })
    const copies: string[] = []
    const view = createView(
        project,
        () => {},
        (value) => copies.push(value),
    )
    const app = createTestApp({ ...view.options, columns: 80, rows: 24 })
    function click(s: string) {
        const point = app.find(s)
        assert.ok(point, s)
        app.click(point.x, point.y)
    }
    return { project, app, dir, copies, click }
}

test('project layout matches Ink, including tabs, empty Run and command bar', (t) => {
    const { app, click } = fixture(t)
    assert.deepEqual(app.find('Orbital'), { x: 3, y: 1 })
    assert.equal(app.cell(3, 1).fg, theme.highlight.toLowerCase())
    assert.equal(app.screen()[3].trim(), 'Run  •  Build  •  Submit')
    assert.deepEqual(app.find('+ Run'), { x: 4, y: 6 })
    assert.deepEqual(app.find('Nothing is running'), { x: 50, y: 13 })
    assert.deepEqual(app.find('No commands run yet'), { x: 3, y: 22 })
    assert.equal(app.focused(), 'run/body')
    click('+ Run')
    assert.ok(app.find('Which platform should we run?'))
    assert.ok(app.find('› Web'))
    app.press('down')
    assert.ok(app.find('› iOS'))
    app.resize(35, 10)
    app.resize(80, 24)
    assert.ok(app.find('› iOS'))
    app.press('escape')
    assert.equal(app.focused(), 'run/body')
    click('Build')
    assert.ok(app.find('Nothing is built yet'))
    app.press('right')
    assert.ok(app.find('Nothing to submit yet'))
    click('Play Store')
    assert.ok(app.find('an AAB release'))
    click('☰')
    assert.ok(app.find('Certificates (.p12)'))
    click('Android')
    assert.ok(app.find('Keystores'))
    click('Google Service')
    assert.ok(app.find('SERVICE ACCOUNT'))
    click('Cloud')
    assert.ok(app.find('Coming soon'))
    app.press('escape')
    assert.ok(app.find('an AAB release'))
    const link = app.find('Go to Build')!
    app.click(link.x + 6, link.y)
    assert.ok(app.find('Nothing is built yet'))
})

test('tab focus is underlined, hover changes color, releasing outside cancels a press', (t) => {
    const { app } = fixture(t)
    assert.equal(app.cell(4, 6).underline, false)
    app.focus('account')
    app.press('tab')
    assert.equal(app.focused(), 'project-tabs/list')
    assert.ok(app.cell(3, 3).underline)
    app.input('\x1b[<35;13;4M')
    assert.equal(app.cell(12, 3).fg, theme.text.primary.toLowerCase())
    app.input('\x1b[<0;5;7M\x1b[<32;35;8M\x1b[<0;35;8m')
    assert.equal(app.find('Which platform'), null)
    assert.equal(app.cell(4, 6).underline, false)
})

test('compact views leave room for their actions at the minimum terminal size', (t) => {
    const { app, click } = fixture(t)
    app.resize(60, 13)
    click('Build')
    assert.ok(app.find('STATUS'))
    assert.ok(app.find('Nothing is built yet'))
    click('+ Build')
    app.press('escape')
    click('☰')
    assert.ok(app.find('+ Create'))
    assert.ok(app.find('+ Import'))
    assert.equal(app.find('DEVICES'), null)
    app.resize(120, 32)
    assert.ok(app.find('DEVICES'))
    assert.ok(app.find('Orbital'))
})

test('recents scroll in a short terminal and dragging a path copies it without opening it', (t) => {
    const { project, dir, copies } = fixture(t)
    const open = t.mock.fn()
    const copy = (text: string) => {
        copies.push(text)
    }
    const selection = createSelection(copy)
    const items = ['First', 'Second', 'Third'].map((name) => ({
        path: dir,
        name,
        found: true,
        opened: new Date().toISOString(),
    }))
    const welcome = createWelcome(project, createLog(copy), selection, open, items)
    const app = createTestApp({
        columns: 60,
        rows: 7,
        mouse: true,
        view(frame) {
            selection.begin('welcome')
            welcome.draw(frame, frame.rect)
        },
    })
    assert.ok(app.find('First'))
    app.press('down')
    assert.ok(app.find('Second'))
    app.press('down')
    assert.ok(app.find('Third'))
    const { x, y } = app.find('uno-vercel-')!
    app.input('\x1b[<0;' + (x + 1) + ';' + (y + 1) + 'M')
    app.input('\x1b[<32;' + (x + 5) + ';' + (y + 1) + 'M')
    app.input('\x1b[<0;' + (x + 5) + ';' + (y + 1) + 'm')
    app.click(x, y)
    assert.deepEqual(copies, [dir])
    assert.equal(open.mock.callCount(), 0)
    app.click(x, y)
    assert.equal(open.mock.callCount(), 1)
    assert.deepEqual(open.mock.calls[0].arguments, [dir])
})

test('click selection copies the original log and a scrollbar drag can resume following', (t) => {
    const { app, drag, copies } = setup(t)
    const last = app.find('#05000')!
    drag(last.x, last.y, last.x + 5, last.y)
    app.click(last.x, last.y)
    assert.deepEqual(copies, ['#05000'])
    app.advance(2100)
    assert.equal(app.find('Copied'), null)
    const bar = app.find('Web · Browser')!
    app.click(76, bar.y + 2)
    assert.ok(app.find('#00001'))
    drag(76, bar.y + 2, 76, app.find('↑ Logs')!.y - 3)
    assert.ok(app.find('#05000'))
})

test('the session traps input, restores focus, and stops only the selected run', (t) => {
    const { app, project, click } = setup(t)
    for (const key of ['r', 'enter', 'down', 'r', 'enter', 'l']) app.press(key)
    assert.equal(app.focused(), 'session-list/body')
    assert.ok(app.find('run ios'))
    app.press('up')
    assert.ok(app.find('run web'))
    const status = app.screen().findIndex((s) => s.includes('Running ·'))
    app.click(app.screen()[status].lastIndexOf('Stop'), status)
    assert.equal(project.targets[0].status, 'stopped')
    assert.equal(project.targets[1].status, 'running')
    assert.ok(app.find('Stopped ·'))
    app.press('escape')
    assert.equal(app.focused(), 'targets/body')
    click('↑ Logs')
    click('Build')
    assert.ok(app.find('↑ Logs'))
    assert.equal(app.find('Nothing is built yet'), null)
})

test('local history, rectangular cell copying and read-only handoff', (t) => {
    const { app, dir, click, copies } = fixture(t)
    const folder = join(dir, 'dist', 'builds', 'build-1')
    mkdirSync(folder, { recursive: true })
    writeFileSync(
        join(folder, 'build.json'),
        JSON.stringify({
            id: 'build-1',
            platform: 'android',
            format: 'aab',
            signing: 'keystore',
            status: 'built',
            created: '2026-02-01',
            aab: 'dist.aab',
            version: '1.2.3',
            buildNumber: 12,
        }),
    )
    click('Build')
    assert.ok(app.find('dist.aab'))
    const { x, y } = app.find('VERSION')!
    const to = app.find('12')!
    app.input('\x1b[<0;' + (x + 1) + ';' + (y + 1) + 'M')
    app.input('\x1b[<32;' + (to.x + 1) + ';' + (to.y + 1) + 'M')
    app.input('\x1b[<0;' + (to.x + 1) + ';' + (to.y + 1) + 'm')
    app.press('c')
    assert.deepEqual(copies, ['VERSION\tBUILD\n1.2.3\t12'])
    click('+ Build')
    click('Copy command')
    assert.equal(copies[1], 'npm run tui -- ' + dir)
    click('Submit')
    click('Play Store')
    assert.ok(app.find('Local build'))
    click('Google Service')
    assert.ok(app.find('SERVICE ACCOUNT'))
})

test('welcome dialog uses the shared create defaults, validates folders and steps back', (t) => {
    const { app, click, project } = fixture(t, true)
    const create = t.mock.fn((_args: string[], _title: string) => {})
    project.create = create
    click('+ Create new project')
    app.press('tab')
    assert.ok(app.find('My Game'))
    app.press('enter')
    app.type('..')
    app.press('enter')
    assert.ok(app.find('is not empty'))
    app.press('backspace')
    app.press('enter')
    // Empty directories are valid. Return to the title without running uno create.
    assert.ok(app.find('Pick your favorite engine'))
    app.press('escape')
    assert.ok(app.find('Where should we create'))
    app.press('escape')
    app.type('Orbit')
    app.resize(35, 10)
    app.resize(80, 24)
    assert.ok(app.find('Orbit'))
    app.press('enter')
    assert.ok(app.find('./orbit'))
    app.press('enter')
    app.press('enter')
    app.press('enter')
    assert.deepEqual(create.mock.calls[0].arguments[0], [
        'create',
        '--title',
        'Orbit',
        '--dir',
        './orbit',
        '--engine',
        'three',
        '--ui',
        'plain',
    ])
})

test('update banner blocks installation while a command runs and can be dismissed', async (t) => {
    const { project } = setup(t)
    let busy = true
    const install = t.mock.fn(async () => null)
    const update = createUpdate(
        () => {},
        () => busy,
        install,
    )
    t.after(() => update.close())
    update.show({ current: '1.0.0', latest: '2.0.0' })
    const view = createView(
        project,
        () => {},
        () => {},
        undefined,
        update,
    )
    const app = createTestApp({ ...view.options, columns: 80, rows: 24 })
    const updateButton = app.find('Update')!
    app.click(updateButton.x, updateButton.y)
    assert.equal(install.mock.callCount(), 0)
    busy = false
    app.frame.redraw()
    app.settle()
    app.click(updateButton.x, updateButton.y)
    await update.close()
    assert.equal(install.mock.callCount(), 1)
    app.frame.redraw()
    app.settle()
    assert.ok(app.find('Update manually'))
    const dismiss = app.find('×')!
    app.click(dismiss.x, dismiss.y)
    assert.deepEqual(app.find('Demo'), { x: 3, y: 1 })
})

test('QR sizes preserve the quiet zone and never clip', () => {
    const qr = createQRCode('uno')
    const app = createTestApp({
        columns: 58,
        rows: 29,
        view(frame) {
            qr(frame, frame.rect)
        },
    })
    assert.equal(app.cell(0, 0).bg, '#ffffff')
    assert.equal(app.cell(8, 4).text, '█')
    app.resize(29, 15)
    assert.equal(app.cell(4, 2).text, '█')
    app.resize(28, 15)
    assert.ok(app.screen().every((s) => !s))
})

const simulator = {
    platform: 'ios',
    kind: 'simulator',
    name: 'Simulator',
    udid: 'abc',
    os: '18.2.1',
    booted: true,
}
const phone = { platform: 'ios', kind: 'device', name: 'Phone', udid: 'def', os: '17.6' }
const tablet = { platform: 'android', kind: 'device', name: 'Tablet', udid: 'ghi', os: '14' }

// Exercise the real runner and the question flow. Only replace the child process
// boundary and the query to Xcode, so no signing or installation reaches a device.
function runFixture(t: TestContext) {
    const screen = fixture(t)
    const calls: Command[] = []
    function finish(command: Command, data?: object, error?: string) {
        if (error) command.ingest(JSON.stringify({ type: 'error', message: error }))
        if (data) command.ingest(JSON.stringify({ type: 'result', data }))
        command.status = error ? 'failed' : data ? 'exited' : 'stopped'
        command.ended = Date.now()
        command.emit('change')
        command.emit('close')
    }
    t.mock.method(Command.prototype, 'start', function (this: Command) {
        calls.push(this)
        this.started = Date.now()
        this.ingest('log for ' + this.args.join(' '))
        this.emit('change')
        return this
    })
    t.mock.method(Command.prototype, 'stop', function (this: Command) {
        this.status = 'stopping'
        this.emit('status')
        this.emit('change')
        finish(this)
    })
    const teams = t.mock.method(RUN_ARGS.team, 'options', () => [
        { value: 'FREE', label: 'Personal', hint: '(FREE, free)' },
        { value: 'TEAM', label: 'Studio', hint: '(TEAM)' },
    ])
    async function flush() {
        await setImmediate()
        screen.app.frame.redraw()
        screen.app.settle()
    }
    async function complete(data?: object, error?: string) {
        finish(calls.at(-1)!, data, error)
        await flush()
    }
    async function choose(platform: string) {
        screen.click('+ Run')
        screen.click(platform)
        assert.deepEqual(calls.at(-1)?.args, ['devices', '--platform', platform.toLowerCase()])
        assert.ok(screen.app.find('Looking for devices'))
        await complete({ devices: [simulator, phone, tablet] })
    }
    function bundle(id: string) {
        const folder = join(screen.dir, 'platforms/ios/App.xcodeproj')
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, 'project.pbxproj'), 'PRODUCT_BUNDLE_IDENTIFIER = ' + id + ';')
    }
    function build(id: string, extra: object, artifact?: string) {
        const folder = join(screen.dir, 'dist/builds', id)
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, 'build.json'), JSON.stringify({ id, status: 'built', ...extra }))
        if (artifact) writeFileSync(join(folder, artifact), '')
    }
    function install() {
        const y = screen.app.screen().findIndex((line, i) => i > 4 && line.includes('Run'))
        assert.ok(y >= 0, screen.app.screen().join('\n'))
        screen.app.click(screen.app.screen()[y].lastIndexOf('Run'), y)
    }
    return { ...screen, calls, complete, flush, choose, teams, bundle, build, install }
}

test('device discovery is scoped by platform, never runs a stale device and keeps prior logs', async (t) => {
    const { app, project, calls, complete, choose, click, teams } = runFixture(t)
    app.press('d')
    app.press('d')
    assert.deepEqual(
        calls.map((c) => c.args),
        [['devices']],
    )
    await complete({ devices: [simulator, phone, tablet] })
    assert.ok(app.find('3 mobile targets found'))
    assert.equal(project.targets.length, 0)
    await choose('iOS')
    assert.ok(app.find('Simulator (simulator, 18.2.1, booted)'))
    assert.equal(app.find('Tablet'), null)
    click('Simulator')
    assert.deepEqual(calls.at(-1)?.args, ['run', '--platform', 'ios', '--device', 'abc'])
    assert.ok(app.find('iOS 18.2'))
    await choose('Android')
    assert.ok(app.find('Tablet (device, Android 14)'))
    click('Tablet')
    assert.deepEqual(calls.at(-1)?.args, ['run', '--platform', 'android', '--device', 'ghi'])
    assert.equal(teams.mock.callCount(), 0)
    click('+ Run')
    click('iOS')
    await complete({ devices: [] })
    assert.ok(app.find('There is no iOS simulator'))
    app.press('escape')
    app.press('escape')
    assert.equal(project.targets.length, 2)
    assert.ok(app.find('Simulator (Simulator)'))
    assert.ok(app.find('log for run'))
})

test('physical iOS signs with the selected team and persists an app id before running', async (t) => {
    const { app, dir, calls, bundle, choose, click, complete, project } = runFixture(t)
    bundle('uno.build.orbital')
    await choose('iOS')
    click('Phone')
    assert.ok(app.find('Which team should sign it?'))
    assert.ok(app.find('Personal (FREE, free)'))
    click('Studio')
    assert.ok(app.find('com.example.orbital'))
    assert.ok(app.find('It cannot change once the app is published.'))
    app.press('enter')
    assert.ok(app.find('app-id is required'))
    app.resize(60, 13)
    app.type('bad')
    app.press('enter')
    assert.ok(app.find('com.example.mygame)'))
    app.resize(80, 24)
    for (let i = 0; i < 3; i++) app.press('backspace')
    app.type('uno.build.mine')
    app.press('enter')
    assert.ok(app.find('provisional app ids'))
    assert.equal(calls.length, 1)
    app.press('escape')
    click('Studio')
    app.type('com.example.orbit')
    app.press('enter')
    assert.deepEqual(calls.at(-1)?.args, [
        'app-id',
        '--set',
        'com.example.orbit',
        '--team',
        'TEAM',
        '--dir',
        dir,
    ])
    assert.equal(calls.at(-1)?.cwd, dir)
    app.press('enter')
    assert.equal(calls.length, 2)
    await complete(undefined, 'Another team owns this app id')
    assert.equal(project.targets.length, 0)
    assert.ok(app.find('Another team owns this app id'))
    assert.ok(app.find('com.example.orbit'))
    app.type('al')
    app.press('enter')
    assert.equal(calls.at(-1)?.args[2], 'com.example.orbital')
    await complete({ appId: 'com.example.orbital' })
    const args = ['run', '--platform', 'ios', '--device', 'def', '--team', 'TEAM']
    assert.deepEqual(calls.at(-1)?.args, args)
    assert.equal(project.targets.length, 1)
    await complete(undefined, 'Could not install')
    click('Retry')
    assert.deepEqual(calls.at(-1)?.args, args)
    assert.equal(calls.filter((c) => c.args[0] === 'app-id').length, 2)
})

test('a configured iPhone skips app id registration, a missing team allows stepping back', async (t) => {
    const { app, calls, bundle, choose, click, teams } = runFixture(t)
    bundle('com.example.app')
    teams.mock.mockImplementationOnce(() => {
        throw new Error('Add an account in Xcode')
    })
    await choose('iOS')
    click('Phone')
    assert.ok(app.find('Add an account in Xcode'))
    app.press('escape')
    click('Phone')
    click('Personal')
    assert.deepEqual(calls.at(-1)?.args, [
        'run',
        '--platform',
        'ios',
        '--device',
        'def',
        '--team',
        'FREE',
    ])
    assert.equal(calls.length, 2)
})

test('Esc cancels discovery or a pending registration, and stale completions cannot launch', async (t) => {
    const { app, calls, bundle, choose, click, flush, project } = runFixture(t)
    bundle('uno.build.game')
    click('+ Run')
    click('Android')
    app.press('escape')
    assert.equal(calls[0].status, 'stopped')
    app.press('escape')
    await choose('iOS')
    click('Phone')
    click('Studio')
    app.type('com.example.game')
    app.press('enter')
    app.press('escape')
    assert.equal(calls.at(-1)?.status, 'stopped')
    await flush()
    assert.ok(app.find('Which team should sign it?'))
    assert.equal(project.targets.length, 0)
})

test('a saved site launches directly and repeated Run replaces the command for its target', (t) => {
    const { app, click, calls, project, build, install } = runFixture(t)
    build('web1', { platform: 'web', dir: 'site' }, 'site')
    click('Build')
    install()
    assert.deepEqual(calls[0].args, ['run', '--build', 'web1', '--platform', 'web'])
    assert.ok(app.find('Web · Browser'))
    app.press('r')
    app.press('r')
    assert.deepEqual(calls[1].args, calls[0].args)
    click('+ Run')
    click('› Web')
    assert.equal(calls[1].status, 'stopped')
    assert.deepEqual(calls[2].args, ['run', '--platform', 'web'])
    assert.equal(project.targets.length, 1)
    assert.equal(project.targets[0].status, 'running')
})

test('saved builds use compatible devices only and never prompt for signing again', async (t) => {
    const { app, click, complete, calls, teams, build, install, bundle } = runFixture(t)
    bundle('uno.build.game')
    build('ios1', { platform: 'ios', distribution: 'ad-hoc', ipa: 'test.ipa' }, 'test.ipa')
    click('Build')
    install()
    assert.ok(app.find('uno run --build ios1'))
    assert.deepEqual(calls[0].args, ['devices', '--platform', 'ios'])
    await complete({ devices: [simulator, phone] })
    assert.equal(app.find('Simulator'), null)
    click('Phone')
    assert.deepEqual(calls[1].args, [
        'run',
        '--build',
        'ios1',
        '--platform',
        'ios',
        '--device',
        'def',
    ])
    assert.equal(teams.mock.callCount(), 0)
    assert.ok(app.find('iOS 17.6'))
})

test('store builds, missing artifacts and failed builds have no Run action', (t) => {
    const { app, click, build } = runFixture(t)
    build('a', { platform: 'android', aab: 'store.aab' }, 'store.aab')
    build('b', { platform: 'android', apk: 'missing.apk' })
    build('c', { platform: 'web', dir: 'site', status: 'failed' }, 'site')
    app.resize(120, 40)
    click('Build')
    assert.equal(
        app
            .screen()
            .slice(5)
            .some((s) => s.includes('Run')),
        false,
    )
})

test('APK history supports emulators and devices, and Esc returns to the build list', async (t) => {
    const { app, click, calls, complete, install, build } = runFixture(t)
    build('android1', { platform: 'android', signing: 'debug', apk: 'app.apk' }, 'app.apk')
    click('Build')
    install()
    assert.deepEqual(calls[0].args, ['devices', '--platform', 'android'])
    await complete({ devices: [] })
    assert.ok(app.find('There is no Android emulator'))
    app.press('escape')
    assert.ok(app.find('app.apk'))
    install()
    await complete({
        devices: [tablet, { ...tablet, kind: 'emulator', name: 'Pixel', udid: 'emu' }],
    })
    assert.ok(app.find('Tablet (device, Android 14)'))
    assert.ok(app.find('Pixel (emulator, Android 14)'))
    app.press('down')
    app.press('enter')
    assert.deepEqual(calls[2].args, [
        'run',
        '--build',
        'android1',
        '--platform',
        'android',
        '--device',
        'emu',
    ])
    assert.ok(app.find('Pixel (Emulator)'))
})

test('closing a project stops outstanding discovery and will not launch a target', async (t) => {
    const { project, click, calls, flush } = runFixture(t)
    click('+ Run')
    click('Android')
    await project.close()
    await flush()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].status, 'stopped')
    assert.equal(project.targets.length, 0)
})
