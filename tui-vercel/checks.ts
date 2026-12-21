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
import { theme } from '../tui/theme.js'
import { createView } from './app.ts'
import { Command } from '../tui/runner.js'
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
        assert.ok(app.find('↑ Logs'))
    }
    app.resize(25, 8)
    assert.ok(app.find('Resize'))
    app.resize(80, 24)
    assert.ok(app.find(href))
})

test('device scan uses Uno identifiers and leaves physical iOS signing to Ink', async (t) => {
    const devices = [
        { platform: 'ios', kind: 'simulator', name: 'Simulator', udid: 'abc' },
        { platform: 'ios', kind: 'device', name: 'Phone', udid: 'def' },
        { platform: 'android', kind: 'device', name: 'Tablet', udid: 'ghi' },
    ]
    const start = t.mock.method(Command.prototype, 'start', function (this: Command) {
        assert.deepEqual(this.args, ['devices'])
        this.ingest(JSON.stringify({ type: 'result', data: { devices } }))
        queueMicrotask(() => this.emit('close'))
        return this
    })
    const project = openProject(process.cwd(), () => {})
    t.after(() => project.close())
    project.scan!()
    project.scan!()
    assert.equal(project.scanning, true)
    await Promise.resolve()
    assert.equal(start.mock.callCount(), 1)
    assert.equal(project.scanning, false)
    assert.deepEqual(
        project.targets.map((target) => target.args),
        [
            ['run', '--platform', 'web'],
            ['run', '--platform', 'ios', '--device', 'abc'],
            ['run', '--platform', 'android', '--device', 'ghi'],
        ],
    )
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
