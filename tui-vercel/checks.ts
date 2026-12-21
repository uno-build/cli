import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createTestApp } from 'tui'
import { createView } from './app.ts'
import { Command } from '../tui/runner.js'
import { demoProject, openProject, type LogLine } from './project.ts'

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
    click('Run')
    assert.ok(app.find('Simulate output for iPhone 16?'))
    click('Pixel 9')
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
    assert.ok(app.find('2 running'))
    click('Stop')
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
    assert.ok(app.find('C copy selection'))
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
        assert.ok(app.find('Q quit'))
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
