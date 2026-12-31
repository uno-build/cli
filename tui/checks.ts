import { symbols } from './lib/symbols.js'
import { testHome } from './testHome.ts'
import { ARGS as BUILD_ARGS } from '../commands/build/args.mjs'
import { CREDENTIALS_FILE, TYPES } from '../lib/credentials.js'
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
import { palette, theme } from './lib/theme.js'
import { canReveal } from './lib/reveal.js'
import { developerIdArgs } from './lib/credentials.js'
import { createView } from './app.ts'
import { Command } from './lib/runner.js'
import { session } from './lib/session.js'
import { ARGS as RUN_ARGS } from '../commands/run/args.mjs'
import { setImmediate } from 'node:timers/promises'
import { demoProject, openProject, type LogLine } from './state/project.ts'
import { Navigation } from './state/navigation.ts'
import { createQuestions } from './state/questions.ts'
import { terminalColors } from './theme.ts'

test('Windows console depth supplements TERM and COLORTERM without overriding NO_COLOR', () => {
    assert.equal(terminalColors({}, 24), 'truecolor')
    assert.equal(terminalColors({ TERM: 'xterm-256color' }, 24), 'truecolor')
    assert.equal(terminalColors({}, 8), '256')
    assert.equal(terminalColors({}, 4), '16')
    assert.equal(terminalColors({ NO_COLOR: '1' }, 24), 'none')
    assert.equal(terminalColors({ COLORTERM: 'truecolor' }), 'truecolor')
    assert.equal(terminalColors({ TERM: 'xterm-256color' }), '256')
    assert.equal(terminalColors({}), '16')
})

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
    const ios = app.screen().findIndex((s) => s.trimStart().startsWith(`${symbols.dot} iOS`))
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
    assert.equal(app.screen()[3].trim(), `Run  ${symbols.dot}  Build  ${symbols.dot}  Submit`)
    assert.deepEqual(app.find('+ Run'), { x: 4, y: 6 })
    assert.deepEqual(app.find('Nothing is running'), { x: 50, y: 13 })
    assert.deepEqual(app.find('No commands run yet'), { x: 3, y: 22 })
    assert.equal(app.focused(), 'run/body')
    click('+ Run')
    assert.ok(app.find('Which platform should we run?'))
    assert.ok(app.find('› Web'))
    app.press('down')
    assert.ok(app.find('› Android'))
    app.resize(35, 10)
    app.resize(80, 24)
    assert.ok(app.find('› Android'))
    app.press('escape')
    assert.equal(app.focused(), 'run/body')
    click('Build')
    assert.ok(app.find('Nothing is built yet'))
    app.press('right')
    assert.ok(app.find('Nothing to submit yet'))
    click('Play Store')
    assert.ok(app.find('an AAB release'))
    click(symbols.menu + ' uno')
    assert.ok(app.find('Certificates (.p12)'))
    click('Android')
    assert.ok(app.find('Keystores'))
    click('Google Service')
    assert.ok(app.find('Go to Google Cloud'))
    click('Cloud')
    assert.ok(app.find('Coming soon'))
    app.press('escape')
    assert.ok(app.find('an AAB release'))
    const link = app.find('Go to Build')!
    app.click(link.x + 6, link.y)
    assert.ok(app.find('Nothing is built yet'))
})

test('Run and Build start on Web, followed by Android and iOS', (t) => {
    const { app, click } = fixture(t)
    for (const tab of ['Run', 'Build']) {
        click(tab)
        click('+ ' + tab)
        const { x, y } = app.find('› Web')!
        app.press('down')
        assert.deepEqual(app.find('› Android'), { x, y: y + 1 })
        app.press('down')
        assert.deepEqual(app.find('› iOS'), { x, y: y + 2 })
        app.press('escape')
    }
})

test('question borders stay muted and only the active option uses primary text', (t) => {
    const { app, click } = fixture(t)
    click('+ Run')
    for (const [columns, rows] of [
        [80, 24],
        [120, 36],
    ]) {
        app.resize(columns, rows)
        const corner = app.find('┌')!
        assert.equal(app.cell(corner.x, corner.y).fg, theme.border.strong.toLowerCase())
        const { x, y } = app.find('› Web')!
        assert.equal(app.cell(x + 2, y).fg, theme.text.primary.toLowerCase())
        assert.ok(app.cell(x + 2, y).bold)
        app.press('down')
        assert.equal(app.cell(x + 2, y).fg, theme.text.secondary.toLowerCase())
        assert.equal(app.cell(x + 2, y).bold, false)
        assert.equal(app.cell(x + 2, y + 1).fg, theme.text.primary.toLowerCase())
        app.press('up')
    }
})

test('hover highlights a question option without answering or blocking arrow keys', (t) => {
    const { app, click } = fixture(t)
    click('+ Run')
    const { x, y } = app.find('Android')!
    app.input('\x1b[<35;' + (x + 12) + ';' + (y + 1) + 'M')
    assert.ok(app.find('› Android'))
    assert.equal(app.cell(x, y).fg, theme.text.primary.toLowerCase())
    assert.equal(app.cell(x, y).bg, palette.brand[950].toLowerCase())
    assert.equal(app.find('› Web'), null)
    app.press('up')
    assert.ok(app.find('› Web'))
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
    const { app, click, dir } = fixture(t)
    writeFileSync(
        join(dir, 'uno.config.json'),
        JSON.stringify({ id: '00000000-0000-4000-8000-000000000003', title: 'Orbital' }),
    )
    app.resize(60, 13)
    click('Build')
    assert.ok(app.find('STATUS'))
    assert.ok(app.find('Nothing is built yet'))
    click('+ Build')
    app.press('escape')
    click(symbols.menu + ' uno')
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

test('local build history, rectangular cell copying and credential navigation', (t) => {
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
    writeFileSync(join(folder, 'dist.aab'), '')
    click('Build')
    const file = app.find('dist.aab')!
    assert.ok(file)
    if (canReveal()) {
        assert.equal(app.cell(file.x, file.y).fg, palette.blue.toLowerCase())
        assert.ok(app.cell(file.x, file.y).underline)
        assert.equal(app.cell(file.x + 'dist.aab'.length + 1, file.y).underline, false)
    }
    const { x, y } = app.find('VERSION')!
    const to = app.find('12')!
    app.input('\x1b[<0;' + (x + 1) + ';' + (y + 1) + 'M')
    app.input('\x1b[<32;' + (to.x + 1) + ';' + (to.y + 1) + 'M')
    app.input('\x1b[<0;' + (to.x + 1) + ';' + (to.y + 1) + 'm')
    app.press('c')
    assert.deepEqual(copies, ['VERSION\tBUILD\n1.2.3\t12'])
    click('+ Build')
    assert.ok(app.find('Which platform should we build?'))
    app.press('escape')
    click('Submit')
    click('Play Store')
    assert.ok(app.find('Ready'))
    click('Import service account key')
    assert.ok(app.find('Go to Google Cloud'))
    click('+ Import')
    assert.ok(app.find('Import Google service account key'))
    app.press('escape')
    assert.ok(app.find('Go to Google Cloud'))
})

test('Create uses one background for the border, field and body and distinguishes defaults and keys', (t) => {
    const { app, click } = fixture(t, true)
    click('+ Create new project')
    const cell = (value: string, offset = 0) => {
        const point = app.find(value)
        assert.ok(point, value)
        return app.cell(point.x + offset, point.y)
    }
    const { x, y } = app.find('┌')!
    assert.equal(app.cell(x + 1, y).bg, theme.bg.raised.toLowerCase())
    assert.equal(app.cell(x, y + 1).bg, theme.bg.raised.toLowerCase())
    for (const value of ['┌', '┘', 'Title', 'My Game', 'Enter accept'])
        assert.equal(cell(value).bg, theme.bg.raised.toLowerCase(), value)
    assert.ok(cell('My Game').inverse)
    assert.equal(cell('My Game', 1).fg, theme.text.tertiary.toLowerCase())
    for (const key of ['Enter', 'Tab', 'Esc'])
        assert.equal(cell(key).fg, theme.text.secondary.toLowerCase(), key)
    assert.equal(cell('accept').fg, theme.text.tertiary.toLowerCase())
    app.press('tab')
    assert.equal(cell('My Game').inverse, false)
    assert.equal(cell('My Game').fg, theme.text.primary.toLowerCase())
    assert.equal(cell('My Game').bg, theme.bg.raised.toLowerCase())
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
        { install },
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
    const dismiss = app.find(symbols.close)!
    app.click(dismiss.x, dismiss.y)
    assert.deepEqual(app.find('Demo'), { x: 3, y: 1 })
})

test('a successful global update requests a restart unless the view is closing', async (t) => {
    for (const closing of [false, true]) {
        const onInstalled = t.mock.fn()
        const update = createUpdate(
            () => {},
            () => false,
            { install: async () => '2.0.0', onInstalled },
        )
        update.show({ current: '1.0.0', latest: '2.0.0' })
        const { project } = setup(t)
        const view = createView(project, () => {}, () => {}, undefined, update)
        const app = createTestApp({ ...view.options, columns: 80, rows: 24 })
        const button = app.find('Update')!
        app.click(button.x, button.y)
        if (!closing) await setImmediate()
        await update.close()
        assert.equal(onInstalled.mock.callCount(), closing ? 0 : 1)
    }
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
    const before = session.commands.length
    t.after(() => {
        session.commands.splice(before)
    })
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
        session.add(this)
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
    return { ...screen, calls, complete, finish, flush, choose, teams, bundle, build, install }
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

test('dragging a truncated build path copies the full path without the file size', (t) => {
    const { app, copies, build, click } = runFixture(t)
    const apk = 'a-long-file-name-that-does-not-fit-in-a-narrow-terminal.apk'
    build('copy1', { platform: 'android', format: 'apk', apk }, apk)
    app.resize(60, 13)
    click('Build')
    const { x, y } = app.find(join('dist', 'builds'))!
    app.input(`\x1b[<0;${x + 1};${y + 1}M`)
    app.input(`\x1b[<32;${x + 6};${y + 1}M`)
    app.input(`\x1b[<0;${x + 6};${y + 1}m`)
    app.press('c')
    assert.deepEqual(copies, [join('dist', 'builds', 'copy1', apk)])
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

function credentialFixture(t: TestContext, credentials: object[] = []) {
    const screen = runFixture(t)
    const { dir } = screen
    const id = '00000000-0000-4000-8000-000000000003'
    writeFileSync(
        join(dir, 'uno.config.json'),
        JSON.stringify({ id, title: 'Orbital', dist: 'dist/' }),
    )
    assert.equal(CREDENTIALS_FILE, join(testHome, '.uno/credentials.json'))
    mkdirSync(join(testHome, '.uno'), { recursive: true })
    writeFileSync(
        CREDENTIALS_FILE,
        JSON.stringify(credentials.map((record) => ({ project: id, blob: 'fixture', ...record }))),
    )
    t.after(() => rmSync(CREDENTIALS_FILE, { force: true }))
    return { ...screen, id }
}

function buildFixture(t: TestContext, credentials: object[] = []) {
    const screen = credentialFixture(t, credentials)
    const { click } = screen
    t.mock.method(BUILD_ARGS.team, 'options', () => [{ value: 'DEV', label: 'Studio' }])
    t.mock.method(BUILD_ARGS.team, 'default', () => 'DEV')
    click('Build')
    click('+ Build')
    return screen
}

test('Build streams steps, prevents a second build, merges the saved result and deletes it by id', async (t) => {
    const { app, click, calls, dir, build, complete, flush, project } = buildFixture(t)
    click('Web')
    assert.deepEqual(calls[0].args, ['build', '--platform', 'web', '--config', 'uno.config.json'])
    assert.ok(app.find(`Building${symbols.pending}`))
    click('+ Build')
    assert.equal(app.find('Which platform should we build?'), null)
    calls[0].ingest(
        JSON.stringify({ type: 'step', status: 'start', id: 1, title: 'Making the site' }),
    )
    await flush()
    assert.ok(app.find('Making the site'))
    const result = { platform: 'web', dir: 'site', version: '1.2.3' }
    build('site1', result, 'site')
    await complete({ ...result, dir: join(dir, 'dist/builds/site1/site'), id: 'site1' })
    assert.ok(app.find('Built'))
    assert.ok(app.find('1.2.3'))
    assert.ok(app.find('1 build'))
    click('Submit')
    click('Build')
    assert.ok(app.find('1 build'))
    assert.equal(app.find('2 builds'), null)
    click('Delete')
    assert.deepEqual(calls[1].args, ['builds', '--action', 'delete', '--id', 'site1'])
    rmSync(join(dir, 'dist/builds/site1'), { recursive: true })
    await complete({ id: 'site1' })
    assert.ok(app.find('Nothing is built yet'))
    assert.equal(project.builder!.targets.size, 0)
})

test('cancelling an Android credential command cancels the build and leaves Run independent', async (t) => {
    const { app, click, calls, flush, project } = buildFixture(t)
    click('Android')
    assert.ok(app.find('› AAB'))
    click('APK')
    click('Create a project keystore')
    assert.deepEqual(calls[0].args, [
        'credentials',
        '--platform',
        'android',
        '--type',
        'keystore',
        '--action',
        'create',
    ])
    click('Run')
    click('+ Run')
    click('Web')
    click('Build')
    click('Cancel')
    await flush()
    assert.ok(app.find('Cancelled'))
    assert.equal(calls.length, 2)
    assert.equal(project.targets[0].status, 'running')
    click('Delete')
    assert.equal(calls.length, 2)
    assert.ok(app.find('Nothing is built yet'))
})

test('Android imports a dropped path and masks the password before chaining a signed APK build', async (t) => {
    const { app, click, dir, calls, complete, project } = buildFixture(t)
    writeFileSync(join(dir, 'test upload.jks'), 'fixture')
    click('Android')
    click('APK')
    click('Import a keystore')
    app.type("'test upload.jks'")
    app.press('enter')
    assert.ok(app.find('password of the keystore'))
    const password = ' s3cret! '
    app.type(password)
    assert.ok(app.find(symbols.dot.repeat(9)))
    assert.equal(app.find('s3cret'), null)
    app.press('enter')
    assert.deepEqual(calls[0].args.slice(-3), ['import', '--file', join(dir, 'test upload.jks')])
    const target = [...project.builder!.targets.values()][0]
    assert.equal(target.env.UNO_KEYSTORE_PASSWORD, password)
    await complete({ keystore: 'fixture' })
    assert.deepEqual(calls[1].args, [
        'build',
        '--platform',
        'android',
        '--release',
        '--format',
        'apk',
        '--signing',
        'project',
        '--config',
        'uno.config.json',
    ])
    assert.ok(
        calls.every(
            (c) => !c.text.includes('s3cret') && !c.lines.some((l) => l.plain.includes('s3cret')),
        ),
    )
})

test('AAB uses the saved project key, confirms the provisional id and appears in Submit', async (t) => {
    const { app, click, dir, calls, complete } = buildFixture(t, [
        { type: TYPES.keystore, sha256: 'AA:BB:CC:DD', expires: '2030-01-01' },
    ])
    const folder = join(dir, 'platforms/android/app')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'build.gradle'), 'applicationId "uno.build.game"')
    click('Android')
    click('AAB')
    assert.ok(app.find('com.example.game'))
    app.type('com.studio.orbit')
    app.press('enter')
    assert.deepEqual(calls[0].args, ['app-id', '--set', 'com.studio.orbit', '--dir', dir])
    await complete(undefined, 'ID rejected')
    assert.ok(app.find('ID rejected'))
    app.press('enter')
    await complete({ appId: 'com.studio.orbit' })
    assert.deepEqual(calls[2].args, [
        'build',
        '--platform',
        'android',
        '--release',
        '--format',
        'aab',
        '--signing',
        'project',
        '--config',
        'uno.config.json',
    ])
    writeFileSync(join(dir, 'game.aab'), '')
    await complete({
        id: 'aab1',
        platform: 'android',
        aab: join(dir, 'game.aab'),
        version: '1.0',
        buildNumber: 12,
        signing: 'keystore',
    })
    click('Submit')
    click('Play Store')
    assert.ok(app.find('Ready'))
    assert.ok(app.find('1.0'))
})

test('iOS offers an Xcode team, excludes enterprise and signs with the selected distribution', async (t) => {
    const { app, click, calls, flush, complete } = buildFixture(t)
    click('iOS')
    assert.ok(app.find('› App Store'))
    assert.equal(app.find('Enterprise'), null)
    click('Ad hoc')
    await flush()
    assert.ok(app.find('App Store Connect API key'))
    click('Xcode team')
    click('Studio')
    assert.deepEqual(calls[0].args, [
        'build',
        '--platform',
        'ios',
        '--target',
        'device',
        '--configuration',
        'release',
        '--distribution',
        'ad-hoc',
        '--signing',
        'team',
        '--team',
        'DEV',
        '--config',
        'uno.config.json',
    ])
    await complete(undefined, 'Could not sign')
    assert.ok(app.find('Failed'))
    assert.ok(app.find('Could not sign'))
})

test('iOS can create a certificate and profile before building with managed signing', async (t) => {
    const { app, click, calls, flush, complete, id } = buildFixture(t, [
        { type: TYPES['api-key'], keyId: 'KEY', issuerId: 'issuer', team: 'TEAM' },
    ])
    click('iOS')
    click('App Store')
    await flush()
    click('Create the App Store profile')
    assert.equal(calls[0].args[4], 'certificate')
    assert.deepEqual(calls[0].args.slice(-2), ['--issuer-id', 'issuer'])
    await complete({ certificate: 'cert' })
    assert.equal(calls[1].args[4], 'profile')
    assert.deepEqual(calls[1].args.slice(-2), ['--project', id])
    await complete({ profile: 'profile' })
    assert.equal(calls[2].args[0], 'build')
    assert.ok(calls[2].args.includes('managed'))
    assert.ok(!calls[2].args.includes('issuer'))
    assert.ok(app.find(`Building${symbols.pending}`))
})

test('signing waits for the profile status, and the warning links to project credentials', async (t) => {
    const { app, click, calls, complete } = buildFixture(t, [
        {
            type: TYPES.profile,
            platform: 'ios',
            id: 'provision',
            distribution: 'app-store',
            certificates: [],
            expires: '2099-01-01',
        },
    ])
    click('iOS')
    click('App Store')
    assert.ok(app.find('Asking Apple'))
    assert.equal(calls[0].args[4], 'profile')
    await complete({ profiles: [{ id: 'provision', status: 'invalid' }] })
    assert.ok(app.find('Apple says the App Store profile is invalid'))
    click('Profiles')
    assert.ok(app.find('Build Credentials'))
    app.press('escape')
    assert.ok(app.find('Nothing is built yet'))
    assert.equal(calls.length, 1)
})

test('leaving the iOS signing question before the status check finishes cannot reopen it', async (t) => {
    const { app, calls, click, flush } = buildFixture(t, [
        {
            type: TYPES.certificate,
            id: 'distribution',
            kind: 'distribution',
            name: 'Foo',
            sha1: 'AABBCC',
            expires: '2099-01-01',
        },
    ])
    click('iOS')
    click('App Store')
    assert.equal(calls[0].args[4], 'certificate')
    app.press('escape')
    app.press('escape')
    app.press('escape')
    await flush()
    assert.equal(calls[0].status, 'stopped')
    assert.ok(app.find('Nothing is built yet'))
    assert.equal(app.find('How should it be signed?'), null)
})

test('a failed delete keeps the row and can be retried', async (t) => {
    const { app, click, calls, complete, build } = runFixture(t)
    build('keep', { platform: 'web', dir: 'site' }, 'site')
    click('Build')
    click('Delete')
    assert.ok(app.find(`Deleting${symbols.pending}`))
    await complete(undefined, 'Folder is locked')
    assert.ok(app.find('Folder is locked'))
    assert.ok(app.find('keep/site'))
    click('Delete')
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0].args, calls[1].args)
})

function submitFixture(t: TestContext, platforms: ('ios' | 'android')[] = ['ios', 'android']) {
    const screen = runFixture(t)
    const { dir, app, build, bundle } = screen
    bundle('com.studio.orbit')
    const folder = join(dir, 'platforms/android/app')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'build.gradle'), 'applicationId "com.studio.game"')
    assert.equal(CREDENTIALS_FILE, join(testHome, '.uno/credentials.json'))
    mkdirSync(join(testHome, '.uno'), { recursive: true })
    writeFileSync(
        CREDENTIALS_FILE,
        JSON.stringify(
            platforms.map((platform) => ({
                type: TYPES[platform === 'ios' ? 'api-key' : 'service-account-key'],
                blob: 'fixture',
            })),
        ),
    )
    t.after(() => rmSync(CREDENTIALS_FILE, { force: true }))

    function ipa(id = 'ios1', version = '1.0', buildNumber = 12) {
        build(
            id,
            { platform: 'ios', distribution: 'app-store', ipa: 'game.ipa', version, buildNumber },
            'game.ipa',
        )
    }
    function aab(id = 'android1', buildNumber = 15) {
        build(
            id,
            {
                platform: 'android',
                signing: 'keystore',
                format: 'aab',
                aab: 'game.aab',
                version: '1.2',
                buildNumber,
            },
            'game.aab',
        )
    }
    function action(text: string, index = 0) {
        const lines = app.screen()
        const y = lines
            .map((_, i) => i)
            .filter((i) => i > 4 && i < lines.length - 3 && lines[i].includes(text))[index]
        assert.ok(y !== undefined, text + '\n' + lines.join('\n'))
        app.click(lines[y].lastIndexOf(text), y)
    }
    return { ...screen, ipa, aab, action }
}

const apple = { app: { name: 'Orbit' }, builds: [] }
const play = { app: { packageName: 'com.studio.game' }, releases: [], versionCodes: [] }

test('Submit waits for App Store Connect, uploads the selected IPA, follows processing and refreshes TestFlight', async (t) => {
    const { app, click, calls, ipa, action, complete, flush, dir } = submitFixture(t)
    ipa()
    click('Submit')
    assert.deepEqual(calls[0].args, [
        'submit',
        '--platform',
        'ios',
        '--action',
        'list',
        '--bundle-id',
        'com.studio.orbit',
    ])
    assert.ok(app.find(`Checking${symbols.pending}`))
    action('Submit')
    assert.equal(calls.length, 1)
    await complete(apple)
    assert.ok(app.find('Ready'))
    if (canReveal()) {
        const path = app.find('game.ipa')!
        assert.equal(app.cell(path.x, path.y).fg, palette.blue.toLowerCase())
        assert.ok(app.cell(path.x, path.y).underline)
    }
    action('Submit')
    assert.deepEqual(calls[1].args, [
        'submit',
        '--platform',
        'ios',
        '--action',
        'upload',
        '--file',
        join('dist', 'builds', 'ios1', 'game.ipa'),
        '--wait',
    ])
    assert.equal(calls[1].cwd, dir)
    assert.ok(app.find(`Uploading${symbols.pending}`))
    calls[1].ingest(
        JSON.stringify({ type: 'step', status: 'start', id: 1, title: 'Processing by Apple' }),
    )
    await flush()
    assert.ok(app.find(`Processing${symbols.pending}`))
    assert.ok(app.find('Apple is processing it'))
    action('Log')
    assert.ok(app.find('Processing by Apple'))
    assert.ok(app.find('Stop'))
    app.press('escape')
    await complete({
        ipa: join(dir, 'dist/builds/ios1/game.ipa'),
        bundleId: 'com.studio.orbit',
        version: '1.0',
        buildNumber: '12',
        state: 'VALID',
    })
    assert.deepEqual(calls[2].args, calls[0].args)
    assert.equal(app.find(`Uploading${symbols.pending}`), null)
    await complete({
        ...apple,
        builds: [
            {
                id: 'remote1',
                version: '1.0',
                buildNumber: '12',
                processing: 'VALID',
                url: 'https://appstoreconnect.apple.com/apps/123/testflight/ios/1',
            },
        ],
    })
    assert.ok(app.find('In TestFlight'))
    const version = app.find('1.0')!
    const link = app.cell(version.x, version.y)
    assert.equal(link.link, 'https://appstoreconnect.apple.com/apps/123/testflight/ios/1')
    assert.equal(link.fg, palette.blue.toLowerCase())
    assert.ok(link.underline)
    assert.equal(app.find('game.ipa'), null)
    click('Build')
    click('Submit')
    assert.equal(calls.length, 3)
})

test('Submit excludes missing files and blocks closed iOS versions and duplicate build numbers', async (t) => {
    const { app, click, ipa, build, complete, calls } = submitFixture(t)
    ipa('old', '1.9', 27)
    ipa('same', '1.11', 32)
    build('gone', { platform: 'ios', distribution: 'app-store', version: '2.0', ipa: 'gone.ipa' })
    build('adhoc', { platform: 'ios', distribution: 'ad-hoc', ipa: 'adhoc.ipa' }, 'adhoc.ipa')
    app.resize(105, 35)
    click('Submit')
    await complete({
        ...apple,
        builds: [
            {
                id: 'r1',
                appStore: { version: '1.10', state: 'READY_FOR_SALE' },
                version: '1.10',
                buildNumber: '18',
            },
            { id: 'r2', processing: 'PROCESSING', version: '1.11', buildNumber: '32' },
            { id: 'r3', processing: 'INVALID', version: '1.11', buildNumber: '31' },
            {
                id: 'r4',
                testflight: { internal: 'MISSING_EXPORT_COMPLIANCE' },
                version: '1.11',
                buildNumber: '30',
            },
        ],
    })
    for (const width of [60, 80, 105]) {
        app.resize(width, 35)
        const closed = app.find(`Can't submit: raise "version" and "build"`)!
        const duplicate = app.find(`Can't submit: raise "build"`)!
        assert.ok(app.screen()[closed.y + 1].includes(join('old', 'game.ipa')))
        assert.ok(app.screen()[duplicate.y + 1].includes(join('same', 'game.ipa')))
        if (width === 105) {
            assert.ok(app.screen()[closed.y].includes('uno.config.json'))
            assert.ok(app.screen()[closed.y].includes('1.9'))
        }
    }
    assert.ok(app.find('Released'))
    assert.ok(app.find('Processing'))
    assert.ok(app.find('Invalid'))
    assert.ok(app.find('No compliance'))
    assert.equal(app.find('Ready'), null)
    assert.equal(app.screen().filter((l) => l.includes('Submit')).length, 1)
    assert.equal(calls.length, 1)
})

test('Google Play compares version codes across versions, shows tracks and submits only an unused AAB', async (t) => {
    const { app, click, calls, action, complete, aab, dir } = submitFixture(t, ['android'])
    aab('taken', 14)
    aab('fresh', 15)
    app.resize(94, 32)
    click('Submit')
    click('Play Store')
    assert.deepEqual(calls[0].args, [
        'submit',
        '--platform',
        'android',
        '--action',
        'list',
        '--package',
        'com.studio.game',
    ])
    await complete({
        ...play,
        versionCodes: ['14', '10'],
        releases: [
            {
                name: '14 (1.0)',
                track: 'internal',
                versionCodes: ['14'],
                status: 'completed',
                userFraction: null,
            },
            {
                name: '10 (0.9)',
                track: 'production',
                versionCodes: ['10'],
                status: 'inProgress',
                userFraction: 0.25,
            },
        ],
    })
    const blocked = app.find("Can't submit: raise build in uno.config.json")!
    const file = app.find(join('taken', 'game.aab'))!
    assert.equal(file.y, blocked.y + 1)
    if (canReveal()) {
        assert.equal(app.cell(file.x, file.y).fg, palette.blue.toLowerCase())
        assert.ok(app.cell(file.x, file.y).underline)
    }
    assert.ok(app.find('In testing'))
    assert.ok(app.find('Internal testing'))
    assert.ok(app.find('Production · 25% of users'))
    assert.ok(app.find('Rolling out'))
    action('Submit')
    assert.deepEqual(calls[1].args, [
        'submit',
        '--platform',
        'android',
        '--action',
        'upload',
        '--file',
        join('dist', 'builds', 'fresh', 'game.aab'),
        '--package',
        'com.studio.game',
    ])
    await complete({
        ...play,
        releases: undefined,
        aab: join(dir, 'dist/builds/fresh/game.aab'),
        versionCode: '15',
        message: 'In testing',
    })
    assert.deepEqual(calls[2].args, calls[0].args)
    await complete({
        ...play,
        versionCodes: ['14', '15'],
        releases: [
            { track: 'internal', status: 'completed', name: '15 (1.2)', versionCodes: ['15'] },
        ],
    })
    assert.ok(app.find('In testing'))
    assert.equal(app.find('Ready'), null)
})

test('one upload per store, cancellation targets the right store and logs stay independent', async (t) => {
    const { app, click, calls, action, complete, ipa, aab, flush, project } = submitFixture(t)
    ipa()
    ipa('ios2', '1.1', 13)
    aab()
    click('Submit')
    await complete(apple)
    action('Submit')
    action('Submit')
    assert.equal(calls.length, 2)
    click('Play Store')
    await complete(play)
    app.resize(60, 13)
    action('Submit')
    assert.equal(project.submitter!.active.length, 2)
    click('App Store')
    app.focus('submit-table/body')
    app.press('up')
    action('Log')
    assert.ok(app.find('Commands'))
    app.press('escape')
    action('Cancel')
    await flush()
    assert.equal(calls[1].status, 'stopped')
    assert.equal(calls[3].status, 'running')
    assert.deepEqual(calls[4].args, calls[0].args)
    await complete(apple)
    assert.ok(app.find('Cancelled'))
    action('Submit')
    assert.deepEqual(calls[5].args, calls[1].args)
    await project.close()
    assert.equal(calls[3].status, 'stopped')
    assert.equal(calls[5].status, 'stopped')
})

test('Submit isolates concurrent store lookups, reuses replies and retries a failed query', async (t) => {
    const { app, click, calls, finish, flush, complete } = submitFixture(t)
    click('Submit')
    click('Play Store')
    click('App Store')
    assert.equal(calls.length, 2)
    finish(calls[1], {
        ...play,
        releases: [{ name: 'Draft 1', status: 'draft', track: 'alpha', versionCodes: ['42'] }],
    })
    await flush()
    assert.equal(app.find('Draft 1'), null)
    assert.ok(app.find('Asking App Store Connect'))
    finish(calls[0], undefined, 'No connection')
    await flush()
    assert.ok(app.find('No connection'))
    click('Retry')
    assert.deepEqual(calls[2].args, calls[0].args)
    await complete(apple)
    assert.equal(app.find('No connection'), null)
    click('Play Store')
    assert.ok(app.find('Draft 1'))
    assert.ok(app.find('Closed testing'))
    assert.equal(calls.length, 3)
})

test('Submit never requests a store without credentials or for a provisional project', async (t) => {
    const { app, click, calls, bundle, ipa } = submitFixture(t, ['ios'])
    bundle('uno.build.demo')
    ipa()
    click('Submit')
    click('Play Store')
    click('Google Service')
    assert.ok(app.find('Go to Google Cloud'))
    app.press('escape')
    click('App Store')
    assert.equal(calls.length, 0)
})

test('Submit reports errors with a log and lets the user retry the same file', async (t) => {
    const { app, click, calls, complete, ipa, action } = submitFixture(t, ['ios'])
    ipa()
    click('Submit')
    await complete(apple)
    action('Submit')
    await complete(undefined, 'Upload refused')
    assert.ok(app.find('Failed'))
    assert.ok(app.find('Upload refused'))
    await complete(apple)
    action('Log')
    assert.ok(app.find('Upload refused'))
    app.press('escape')
    action('Submit')
    assert.deepEqual(calls[3].args, calls[1].args)
})

test('Submit follows a build in progress and makes it eligible only after success', async (t) => {
    const { app, click, calls, complete, dir } = buildFixture(t, [
        { type: TYPES.keystore, sha256: 'AA:BB:CC:DD' },
    ])
    click('Android')
    click('AAB')
    click('Submit')
    click('Play Store')
    assert.ok(app.find(`Building${symbols.pending}`))
    assert.equal(app.find('Ready'), null)
    const aab = join(dir, 'game.aab')
    writeFileSync(aab, '')
    await complete({ aab, id: 'aab', platform: 'android', version: '1.0', buildNumber: 4 })
    assert.ok(app.find('Ready'))
    assert.ok(app.find('Import service account key'))
    assert.equal(calls.length, 1)
})

test('Submit keeps successful files out of the queue during later uploads even if the store is behind', async (t) => {
    const { app, ipa, click, action, complete, dir, calls } = submitFixture(t, ['ios'])
    ipa('ios1', '1.0', 12)
    ipa('ios2', '1.1', 13)
    click('Submit')
    await complete(apple)
    action('Submit')
    await complete({
        ipa: join(dir, 'dist/builds/ios2/game.ipa'),
        version: '1.1',
        buildNumber: '13',
        state: 'VALID',
        bundleId: 'com.studio.orbit',
    })
    await complete(apple)
    action('Submit')
    assert.ok(calls[1].args.includes(join('dist', 'builds', 'ios2', 'game.ipa')))
    assert.ok(calls[3].args.includes(join('dist', 'builds', 'ios1', 'game.ipa')))
    assert.equal(app.find('Ready'), null)
    assert.ok(app.find(`Uploading${symbols.pending}`))
})

test('an upload protects its file in Build until the command ends', async (t) => {
    const { app, ipa, click, action, complete, calls } = submitFixture(t, ['ios'])
    ipa()
    click('Submit')
    await complete(apple)
    action('Submit')
    click('Build')
    click('Delete')
    assert.equal(calls.length, 2)
    await complete(undefined, 'Disconnected')
    click('Delete')
    assert.deepEqual(calls[2].args, ['builds', '--action', 'delete', '--id', 'ios1'])
    await complete(undefined, 'Read-only folder')
    assert.ok(app.find('Read-only folder'))
})

test('changing bundle id drops the old store request and closing stops the new one', async (t) => {
    const { app, bundle, click, calls, project, flush } = submitFixture(t, ['ios'])
    click('Submit')
    click('Build')
    bundle('com.studio.new')
    click('Submit')
    await flush()
    assert.equal(calls.length, 2)
    assert.equal(calls[0].status, 'stopped')
    assert.equal(calls[1].args.at(-1), 'com.studio.new')
    assert.ok(app.find('Asking App Store Connect'))
    assert.equal(app.find('Retry'), null)
    await project.close()
    assert.equal(calls[1].status, 'stopped')
})

const issuer = '00000000-0000-4000-8000-000000000021'
const teamKey = {
    type: TYPES['api-key'],
    id: 'key1',
    keyId: 'TESTKEY123',
    team: 'TEAM',
    issuerId: issuer,
}
const signingCert = {
    type: TYPES.certificate,
    id: 'cert1',
    name: 'Apple Distribution: Studio (TEAM)',
    kind: 'distribution',
    team: 'TEAM',
    expires: '2099-01-01',
    sha1: '1234567890',
}
const savedProvision = {
    type: TYPES.profile,
    platform: 'ios',
    id: 'profile1',
    distribution: 'app-store',
    certificates: [signingCert.sha1],
    team: 'TEAM',
    expires: '2099-01-01',
}

test('empty credential sections match Ink and long guides scroll above Import', (t) => {
    const { app, click } = credentialFixture(t)
    app.resize(120, 34)
    click(symbols.menu + ' uno')
    for (const platform of ['Apple', 'Android']) {
        click(platform)
        assert.deepEqual(app.find('Orbital'), { x: 3, y: 13 })
        assert.deepEqual(app.find('+ Create'), { x: 4, y: 15 })
        assert.deepEqual(app.find('+ Import'), { x: 16, y: 15 })
    }
    click('Apple')
    click('Certificates')
    assert.equal(app.find('SHA-1'), null)
    assert.deepEqual(app.find('No certificates yet.'), { x: 3, y: 10 })
    assert.deepEqual(app.find('+ Import'), { x: 15, y: 12 })
    click('App Store Connect API key')
    assert.equal(app.find('ISSUER'), null)
    assert.deepEqual(app.find('No keys yet.'), { x: 3, y: 10 })
    assert.deepEqual(app.find('+ Import'), { x: 4, y: 16 })
    const url = 'https://appstoreconnect.apple.com'
    const link = app.find(url)!
    assert.equal(app.cell(link.x, link.y).link, url)
    assert.equal(app.cell(link.x, link.y).fg, palette.blue.toLowerCase())
    assert.ok(app.cell(link.x, link.y).underline)
    const admin = app.find('Admin')!
    assert.equal(app.cell(admin.x, admin.y).fg, theme.text.primary.toLowerCase())
    click('Android')
    click('Google Service')
    assert.equal(app.find('SERVICE ACCOUNT'), null)
    assert.deepEqual(app.find('+ Import'), { x: 4, y: 19 })
    app.resize(80, 24)
    const action = app.find('+ Import')!
    const first = app.find('Go to Google Cloud')!
    app.wheel(first.x, first.y, 'down')
    assert.equal(app.find('Go to Google Cloud'), null)
    app.focus('guide-serviceAccountKeys/viewport')
    app.press('end')
    assert.ok(app.find('presence.'))
    assert.deepEqual(app.find('+ Import'), action)
    click('+ Import')
    assert.ok(app.find('Import Google service account key'))
})

test('credentials group rows under one team and keep actions beside the selected record', async (t) => {
    const certs = [
        { ...signingCert, appleId: 'CERTABC123' },
        { ...signingCert, id: 'cert2', kind: 'development', sha1: '0987654321', status: 'revoked' },
    ]
    const { app, click, complete } = credentialFixture(t, [teamKey, ...certs])
    app.resize(120, 34)
    click(symbols.menu + ' uno')
    click('Certificates')
    await complete({ certificates: certs })
    assert.deepEqual(app.find('KIND'), { x: 3, y: 10 })
    assert.deepEqual(app.find('Studio  TEAM'), { x: 3, y: 13 })
    assert.equal(app.screen().filter((line) => line.includes('Studio')).length, 1)
    assert.deepEqual(app.find('Distribution'), { x: 3, y: 15 })
    assert.deepEqual(app.find('Development'), { x: 3, y: 16 })
    assert.deepEqual(app.find('Export'), { x: 100, y: 15 })
    assert.deepEqual(app.find('+ Create'), { x: 4, y: 20 })
    const id = app.find('CERTABC123')!
    assert.ok(app.cell(id.x, id.y).underline)
    assert.equal(app.cell(id.x, id.y).fg, palette.blue.toLowerCase())
    for (const width of [120, 80, 60]) {
        app.resize(width, 24)
        for (const name of ['Distribution', 'Development']) {
            const line = app.screen()[app.find(name)!.y]
            assert.ok(line.includes('Export   Remove'), line)
        }
    }
})

test('credentials for a project without an id never offer to overwrite a key', (t) => {
    const { app, click } = fixture(t)
    click(symbols.menu + ' uno')
    assert.ok(app.find('No id in its uno.config.json'))
    assert.equal(app.find('+ Create'), null)
    click('Android')
    assert.equal(app.find('+ Import'), null)
})

test('missing credentials guide the user from profiles to certificates and team key import', (t) => {
    const { app, click, calls } = credentialFixture(t)
    click(symbols.menu + ' uno')
    click('+ Create')
    assert.ok(app.find('To create a profile'))
    click('Certificates')
    click('+ Create')
    assert.ok(app.find('To create a certificate'))
    click('App Store Connect API key')
    click('+ Import')
    assert.ok(app.find('Which .p8?'))
    app.press('escape')
    assert.equal(calls.length, 0)
})

test('Android keystore create, export, cancel by default, explicit removal and refreshed list', async (t) => {
    const { dir, id, app, click, calls, complete } = credentialFixture(t)
    click(symbols.menu + ' uno')
    click('Android')
    click('+ Create')
    click('+ Create')
    const base = ['credentials', '--platform', 'android', '--type', 'keystore', '--action']
    assert.deepEqual(
        calls.map((c) => c.args),
        [[...base, 'create', '--project', id]],
    )
    const key = { project: id, id: 'jks1', sha256: 'AA:BB:CC:DD', expires: '2099-01-01' }
    await complete(key)
    assert.deepEqual(calls[1].args, [...base, 'list', '--all'])
    await complete({ keystores: [key] })
    assert.ok(app.find('AA:BB:CC:DD'))
    assert.equal(app.find('+ Create'), null)
    click('Export')
    app.type('missing')
    app.press('enter')
    assert.ok(app.find('Folder not found'))
    const out = join(dir, 'missing')
    mkdirSync(out)
    app.press('enter')
    assert.deepEqual(calls[2].args, [...base, 'export', '--id', key.id, '--dir', out])
    await complete({ file: join(out, 'release.jks'), passwordFile: join(out, 'release.password') })
    for (const name of ['release.jks', 'release.password']) {
        const path = app.find(name)
        assert.ok(path)
        if (canReveal()) {
            assert.equal(app.cell(path.x, path.y).fg, palette.blue.toLowerCase())
            assert.ok(app.cell(path.x, path.y).underline)
        }
    }
    click('Remove')
    assert.ok(app.find('› Cancel'))
    app.press('enter')
    assert.equal(calls.length, 3)
    click('Remove')
    click('Yes, delete it')
    assert.deepEqual(calls[3].args, [...base, 'remove', '--id', key.id])
    await complete({ removed: key })
    await complete({ keystores: [] })
    assert.equal(app.find('Export'), null)
    assert.ok(app.find('Removed keystore'))
    assert.ok(app.find('+ Import'))
})

test('credential passwords are masked and sent only through the per-command environment', async (t) => {
    const { app, click, calls, complete, project, dir, id } = credentialFixture(t)
    const execute = t.mock.fn(project.execute!)
    project.execute = execute
    click(symbols.menu + ' uno')
    for (const [index, [tab, file, variable]] of [
        ['Certificates', 'signing cert.p12', 'UNO_CERTIFICATE_PASSWORD'],
        ['Android', 'signing key.jks', 'UNO_KEYSTORE_PASSWORD'],
    ].entries()) {
        click(tab)
        click('+ Import')
        writeFileSync(join(dir, file), 'placeholder')
        app.type("'" + file + "'")
        app.press('enter')
        assert.ok(app.find('password'))
        app.type(' secret-value ')
        assert.ok(app.find(symbols.dot.repeat(4)))
        assert.equal(app.find('secret-value'), null)
        app.press('enter')
        const command = calls[index]
        assert.equal(command.text.includes('secret-value'), false)
        assert.deepEqual(command.args.slice(5), [
            '--action',
            'import',
            '--file',
            join(dir, file),
            ...(index ? ['--project', id] : []),
        ])
        assert.deepEqual(execute.mock.calls[index].arguments[2], { [variable]: ' secret-value ' })
        await complete(undefined, 'Invalid credentials')
        assert.ok(app.find('Invalid credentials'))
    }
})

test('a rejected App Store Connect key preserves its file and asks for corrected ids', async (t) => {
    const { app, dir, calls, click, flush, complete } = credentialFixture(t)
    const file = join(dir, 'AuthKey_TESTKEY123.p8')
    writeFileSync(file, 'placeholder')
    click(symbols.menu + ' uno')
    click('App Store Connect API key')
    click('+ Import')
    app.type('AuthKey_TESTKEY123.p8')
    app.press('enter')
    assert.ok(app.find('What is the issuer id?'))
    app.type(issuer)
    app.press('enter')
    assert.deepEqual(calls[0].args.slice(5), [
        '--action',
        'import',
        '--file',
        file,
        '--key-id',
        'TESTKEY123',
        '--issuer-id',
        issuer,
    ])
    calls[0].ingest(
        JSON.stringify({ type: 'error', code: 'key_rejected', message: 'Key rejected' }),
    )
    calls[0].status = 'failed'
    calls[0].emit('close')
    await flush()
    assert.ok(app.find('What is the key id?'))
    assert.ok(app.find('TESTKEY123'))
    app.type('REPLACE123')
    app.press('enter')
    app.press('enter')
    assert.deepEqual(calls[1].args.slice(7), [
        '--file',
        file,
        '--key-id',
        'REPLACE123',
        '--issuer-id',
        issuer,
    ])
    await complete(teamKey)
    await complete({ apiKeys: [teamKey] })
    assert.ok(app.find('TESTKEY123'))
    click('Export')
    app.type('.')
    app.press('enter')
    await complete({ file, issuerId: issuer })
    assert.ok(app.find('Its issuer id, which import asks: ' + issuer))
})

test('Developer ID navigation preserves the draft and only Save submits the certificate', async (t) => {
    const project = demoProject(() => app.frame.redraw())
    const questions = createQuestions(project, new Navigation())
    t.after(() => {
        questions.close()
        project.close()
    })
    const team = 'ABCDE12345'
    const cer = join(testHome, 'Developer ID.cer')
    writeFileSync(cer, 'mock certificate')
    const execute = t.mock.fn(async (args: string[]) => ({
        data: {
            team: args[args.indexOf('--team') + 1],
            csr: join(testHome, 'request.certSigningRequest'),
            portal: 'https://example.test',
        },
    }))
    const args = developerIdArgs(execute, () => true, undefined)
    const submit = t.mock.fn()
    const form = { id: 'developer', title: 'Create', note: '', submit }
    const app = createTestApp({ view: questions.draw })
    function activate(id: string) {
        assert.ok(app.focus('developer-' + id), id)
        app.press('enter')
    }
    async function settle() {
        await setImmediate()
        app.frame.redraw()
        app.settle()
    }

    questions.open({ ...form, args: { 'team-id': args['team-id'], cer: args.cer } })
    await settle()
    app.type(team)
    app.press('enter')
    await settle()
    activate('cer-apple-back')
    activate('team-id-team-next')
    await settle()
    assert.equal(execute.mock.callCount(), 0)
    activate('cer-apple-next')
    await settle()
    assert.equal(execute.mock.callCount(), 0)
    assert.equal(app.focus('developer-cer-upload-next'), false)
    assert.equal(app.focus('developer-cer-upload-show'), false)
    execute.mock.mockImplementationOnce(async () => {
        throw new Error('Could not write signing request')
    })
    activate('cer-upload-generate')
    await settle()
    assert.equal(app.focus('developer-cer-upload-next'), false)
    assert.equal(app.focus('developer-cer-upload-show'), false)
    activate('cer-upload-generate')
    await settle()
    assert.equal(execute.mock.callCount(), 2)
    assert.equal(app.focus('developer-cer-upload-generate'), false)
    assert.equal(app.focus('developer-cer-upload-show'), canReveal())
    assert.equal(execute.mock.calls.at(-1)?.arguments[0].at(-1), team)
    activate('cer-upload-next')
    app.press('escape')
    assert.equal(questions.active, false)
    assert.equal(submit.mock.callCount(), 0)

    const teams = {
        ...args['developer-team'],
        when: () => true,
        options: () => [
            { value: team, label: team },
            { value: 'OTHER98765', label: 'OTHER98765' },
            { value: 'other', label: 'Enter another Team ID' },
        ],
    }
    questions.open({ ...form, args: { ...args, 'developer-team': teams } })
    await settle()
    app.press('down')
    app.press('down')
    activate('developer-team-team-next')
    await settle()
    assert.equal(app.focus('developer-team-id-team-open'), canReveal())
    activate('team-id-team-back')
    await settle()
    assert.ok(app.focus('developer-developer-team-team-list'))
    app.press('up')
    activate('developer-team-team-next')
    await settle()
    activate('cer-apple-next')
    await settle()
    assert.equal(execute.mock.callCount(), 2)
    activate('cer-upload-generate')
    await settle()
    assert.equal(execute.mock.calls.at(-1)?.arguments[0].at(-1), 'OTHER98765')
    activate('cer-upload-next')
    assert.equal(app.focus('developer-cer-import-next'), false)
    app.input('\x1b[200~"' + cer + '"\x1b[201~')
    activate('cer-import-back')
    activate('cer-upload-back')
    activate('cer-apple-next')
    await settle()
    assert.equal(app.focus('developer-cer-upload-generate'), false)
    activate('cer-upload-next')
    assert.equal(execute.mock.callCount(), 3)
    activate('cer-import-next')
    await setImmediate()
    assert.deepEqual(execute.mock.calls.at(-1)?.arguments[0].slice(-2), ['--cer', cer])
    assert.equal(submit.mock.callCount(), 1)
    assert.equal(questions.active, false)
})

test('certificates select an Apple team and display revocation and offline warnings', async (t) => {
    const { app, click, complete, calls } = credentialFixture(t, [
        teamKey,
        { ...teamKey, id: 'key2', keyId: 'OTHER12345', issuerId: 'issuer2' },
    ])
    click(symbols.menu + ' uno')
    click('Certificates')
    click('+ Create')
    click('Distribution')
    click('OTHER12345')
    assert.deepEqual(calls[0].args.slice(4), [
        'certificate',
        '--action',
        'create',
        '--kind',
        'distribution',
        '--issuer-id',
        'issuer2',
    ])
    await complete(signingCert)
    calls[1].ingest(JSON.stringify({ type: 'warn', text: 'Could not reach Apple' }))
    await complete({ certificates: [{ ...signingCert, status: 'revoked' }] })
    assert.ok(app.find('Revoked'))
    assert.ok(app.find('Studio  TEAM'))
    assert.ok(app.find('Offline'))
    click('Remove')
    app.press('escape')
    assert.equal(calls.length, 2)
})

test('profile creation limits distributions and registers a provisional id with the signing team', async (t) => {
    const { app, dir, id, click, complete, calls, bundle } = credentialFixture(t, [
        signingCert,
        savedProvision,
    ])
    bundle('uno.build.demo')
    click(symbols.menu + ' uno')
    assert.ok(app.find('App Store'))
    click('+ Create')
    assert.ok(app.find('› Ad hoc'))
    assert.equal(app.find('› App Store'), null)
    app.press('enter')
    assert.ok(app.find('com.example.demo'))
    app.type('com.studio.orbit')
    app.press('enter')
    assert.deepEqual(calls[0].args, [
        'app-id',
        '--set',
        'com.studio.orbit',
        '--team',
        'TEAM',
        '--dir',
        dir,
    ])
    await complete(undefined, 'Identifier taken')
    assert.ok(app.find('Identifier taken'))
    app.press('enter')
    await complete({ appId: 'com.studio.orbit' })
    assert.deepEqual(calls[2].args.slice(4), [
        'profile',
        '--action',
        'create',
        '--distribution',
        'ad-hoc',
        '--certificate',
        'cert1',
        '--project',
        id,
    ])
    await complete({ id: 'profile2' })
    assert.deepEqual(calls[3].args.slice(4), ['profile', '--action', 'list', '--all'])
    await complete({
        profiles: [
            { ...savedProvision, project: id, status: 'invalid', certificateStatus: 'revoked' },
        ],
    })
    assert.ok(app.find('Invalid'))
    assert.ok(app.find('Revoked'))
})

test('an unfinished Apple lookup cannot restore a profile after removal or change the next section', async (t) => {
    const { app, click, complete, calls } = credentialFixture(t, [savedProvision, teamKey])
    click(symbols.menu + ' uno')
    assert.ok(app.find('App Store'))
    assert.deepEqual(calls[0].args.slice(4), ['profile', '--action', 'list', '--all'])
    click('Remove')
    click('Yes, delete it')
    assert.deepEqual(calls[1].args.slice(4), ['profile', '--action', 'remove', '--id', 'profile1'])
    await complete({ removed: savedProvision })
    assert.equal(calls[0].status, 'stopped')
    click('Android')
    assert.equal(calls[2].status, 'stopped')
    assert.ok(app.find('Keystores'))
    assert.equal(app.find('Stopped'), null)
})

test('Google service account import validates JSON paths, displays the account and removes by id', async (t) => {
    const { dir, app, click, calls, complete } = credentialFixture(t)
    click(symbols.menu + ' uno')
    click('Android')
    click('Google Service')
    click('+ Import')
    writeFileSync(join(dir, 'key.txt'), 'placeholder')
    app.type('key.txt')
    app.press('enter')
    assert.ok(app.find('Not a .json file'))
    app.press('escape')
    click('+ Import')
    writeFileSync(join(dir, 'key.json'), 'placeholder')
    app.type('key.json')
    app.press('enter')
    assert.deepEqual(calls[0].args.slice(4), [
        'service-account-key',
        '--action',
        'import',
        '--file',
        join(dir, 'key.json'),
    ])
    const key = {
        id: 'google1',
        projectId: 'studio',
        clientId: '1234',
        email: 'studio@example.com',
        keyId: '1234567890123456789',
    }
    await complete(key)
    await complete({ serviceAccountKeys: [key] })
    assert.ok(app.find('studio@example.com'))
    assert.ok(app.find('123456789012'))
    click('Remove')
    app.press('down')
    app.press('enter')
    assert.deepEqual(calls[2].args.slice(4), [
        'service-account-key',
        '--action',
        'remove',
        '--id',
        'google1',
    ])
})

test('importing a profile for a recent project uses its id and its own provisional bundle id', async (t) => {
    const { app, dir, calls, click, complete } = credentialFixture(t)
    const other = join(dir, 'sibling')
    const config = join(other, 'platforms/ios/App.xcodeproj')
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, 'project.pbxproj'), 'PRODUCT_BUNDLE_IDENTIFIER = uno.build.sibling;')
    const id = '00000000-0000-4000-8000-000000000022'
    writeFileSync(join(other, 'uno.config.json'), JSON.stringify({ title: 'Sibling', id }))
    const recent = join(testHome, '.uno/projects.json')
    writeFileSync(recent, JSON.stringify([{ id, path: other, opened: '2026-01-01' }]))
    t.after(() => rmSync(recent, { force: true }))
    writeFileSync(join(dir, 'profile.mobileprovision'), 'placeholder')
    click(symbols.menu + ' uno')
    const owner = app.find('Sibling')!
    const label = app.screen()[owner.y + 1]
    assert.ok(label.includes('+ Import'))
    app.click(label.indexOf('+ Import'), owner.y + 1)
    app.type('profile.mobileprovision')
    app.press('enter')
    assert.ok(app.find('com.example.sibling'))
    app.type('com.studio.sibling')
    app.press('enter')
    assert.deepEqual(calls[0].args, ['app-id', '--set', 'com.studio.sibling', '--dir', other])
    await complete({ appId: 'com.studio.sibling' })
    assert.deepEqual(calls[1].args.slice(4), [
        'profile',
        '--action',
        'import',
        '--file',
        join(dir, 'profile.mobileprovision'),
        '--project',
        id,
    ])
})

test('the credentials list scrolls by keyboard and removes only the confirmed account', async (t) => {
    const keys = Array.from({ length: 8 }, (_, index) => ({
        type: TYPES['service-account-key'],
        email: 'user' + index + '@example.com',
        keyId: 'KEY' + index,
        id: 'id' + index,
    }))
    const { app, click, calls, complete } = credentialFixture(t, keys)
    click(symbols.menu + ' uno')
    click('Android')
    click('Google Service')
    await complete({ serviceAccountKeys: keys })
    app.resize(60, 13)
    app.focus('credential-list-serviceAccountKeys/body')
    app.press('end')
    const last = app.find('user7@example.com')!
    const remove = app.screen()[last.y].indexOf('Remove')
    assert.ok(remove > last.x)
    app.click(remove, last.y)
    assert.ok(app.find('user7@example.com'))
    app.press('down')
    app.press('enter')
    assert.deepEqual(calls[1].args.slice(-4), ['--action', 'remove', '--id', 'id7'])
})

test('without an Apple key certificates show local expiry and never start a lookup', (t) => {
    const { app, click, calls } = credentialFixture(t, [
        signingCert,
        { ...signingCert, id: 'older', sha1: 'ABCDE', expires: '2000-01-01' },
    ])
    click(symbols.menu + ' uno')
    click('Certificates')
    assert.ok(app.find('Expired'))
    assert.ok(app.find('No key'))
    assert.equal(calls.length, 0)
})
