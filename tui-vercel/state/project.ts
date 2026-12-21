import { basename, join } from 'node:path'
import { existsSync } from 'node:fs'
import { session } from '../../tui/session.js'
import { projectName } from '../../lib/projects.js'
import { once } from 'node:events'
import { Command, Runner } from '../../tui/runner.js'
import type { KIND_COLORS } from '../../tui/events.js'

export interface LogLine {
    plain: string
    kind: keyof typeof KIND_COLORS
    pieces: { text: string; fg?: string; bold?: boolean; href?: string }[]
}

export interface SessionCommand {
    id: number
    args: string[]
    text: string
    started: number
    ended: number | null
    status: string
    running: boolean
    lines: LogLine[]
    stop: () => void
}

export interface Target {
    platform: string
    os?: string
    key: string
    label: string
    detail: string
    args: string[]
    lines: LogLine[]
    status: string
}

export interface Project {
    name: string
    dir?: string
    welcome?: boolean
    commands: SessionCommand[]
    create?: (args: string[], title: string) => void
    creation?: Target
    targets: Target[]
    scan?: () => void
    scanning?: boolean
    notice: string
    toggle: (target: Target) => void
    close: () => Promise<void>
    kill: () => void
}

interface Device {
    platform: 'ios' | 'android'
    kind: string
    name: string
    udid: string
    os?: string
}

function web(): Target {
    return {
        key: 'web',
        platform: 'web',
        label: 'Web',
        detail: 'Browser',
        args: ['run', '--platform', 'web'],
        lines: [],
        status: 'idle',
    }
}

function mobile(device: Device): Target {
    const { platform, name, udid, kind } = device
    return {
        key: platform + ':' + udid,
        platform,
        os: device.os,
        label: name,
        detail: kind.charAt(0).toUpperCase() + kind.slice(1),
        args: ['run', '--platform', platform, '--device', udid],
        lines: [],
        status: 'idle',
    }
}

// The runner owns each command and its rolling log. Keep past targets after a scan
// so an unplugged device never makes a running command or its log unreachable.
export function openProject(dir: string, redraw: () => void): Project {
    const runner = new Runner(dir)
    let scan: Command | undefined
    const project: Project = {
        dir,
        name: projectName(dir) ?? basename(dir),
        welcome: !existsSync(join(dir, 'uno.config.json')),
        commands: session.commands,
        create(args, title) {
            runner.start({
                key: 'create',
                label: title,
                detail: args[args.indexOf('--dir') + 1],
                args,
                env: undefined,
            })
        },
        targets: [web()],
        notice: 'Scan to find simulators, emulators and devices.',
        scan() {
            if (scan) return
            project.scanning = true
            project.notice = 'Looking for devices…'
            scan = new Command({ args: ['devices'], cwd: dir, env: undefined, detached: true })
            const command = scan
            command.once('close', () => {
                scan = undefined
                project.scanning = false
                const devices: Device[] | undefined = command.result?.devices
                if (!devices) {
                    project.notice = command.error?.message ?? command.failure ?? 'Scan stopped'
                } else {
                    // A physical iPhone needs the signing team and App ID flow from Ink.
                    const available = devices.filter(
                        (d) => d.platform !== 'ios' || d.kind !== 'device',
                    )
                    const found = [web(), ...available.map(mobile)]
                    const retained = project.targets.filter((t) => runner.targets.has(t.key))
                    const byKey = new Map([...found, ...retained].map((t) => [t.key, t]))
                    project.targets = [...byKey.values()]
                    project.notice =
                        available.length +
                        (available.length === 1
                            ? ' mobile target found'
                            : ' mobile targets found') +
                        (devices.length > available.length
                            ? ' · Use Ink for physical iOS devices'
                            : '')
                }
                redraw()
            })
            command.on('change', redraw)
            command.once('close', () => command.off('change', redraw))
            command.start()
        },
        toggle(target) {
            if (target.status === 'running') runner.stop(target.key)
            else if (target.status !== 'stopping') {
                const { key, label, detail, args } = target
                runner.start({ key, label, detail, args, env: undefined })
            }
        },
        async close() {
            const finished = scan && once(scan, 'close')
            scan?.stop()
            await Promise.all([runner.stopAll(), finished])
            session.off('change', redraw)
            Runner.all.delete(runner)
        },
        kill() {
            scan?.kill()
            runner.killAll()
        },
    }
    session.on('change', redraw)
    runner.on('change', () => {
        project.creation = runner.targets.get('create')
        for (const target of project.targets) {
            const run = runner.targets.get(target.key)
            if (run) {
                target.lines = run.lines
                target.status = run.status
            }
        }
        redraw()
    })
    return project
}

// The demo never starts a subprocess. Exercise the same 5,000-line
// window as Runner, including the case where a new line evicts the oldest one.
export function demoProject(redraw: () => void): Project {
    const targets = [
        web(),
        mobile({ platform: 'ios', kind: 'simulator', name: 'iPhone 16', udid: 'demo-ios' }),
        mobile({ platform: 'android', kind: 'emulator', name: 'Pixel 9', udid: 'demo-android' }),
    ]
    const timers = new Map<string, NodeJS.Timeout>()
    const commands: SessionCommand[] = []
    let serial = 0
    function append(target: Target) {
        const n = ++serial
        const elapsed = ((n * 17) % 120) + 1
        const message =
            n % 17 === 0
                ? 'Rebuilding after a file change'
                : n % 5 === 0
                  ? 'Bundle ready in ' + elapsed + ' ms'
                  : 'Rendered frame in ' + (elapsed / 10).toFixed(1) + ' ms'
        const plain = '#' + String(n).padStart(5, '0') + '  ' + target.label + '  ' + message
        target.lines.push({
            plain,
            pieces: [{ text: plain }],
            kind: n % 17 === 0 ? 'warn' : n % 5 === 0 ? 'success' : 'out',
        })
        if (target.lines.length > 5000) target.lines.shift()
    }
    for (let i = 0; i < 5000; i++) append(targets[0])
    const thisProject: Project = {
        name: 'Demo',
        commands,
        targets,
        notice: 'Simulated output · Run to stream logs',
        toggle(target) {
            if (timers.has(target.key)) {
                clearInterval(timers.get(target.key))
                timers.delete(target.key)
                target.status = 'stopped'
                const current = commands.findLast((c) => c.args === target.args)!
                current.status = 'stopped'
                current.ended = Date.now()
                current.running = false
            } else {
                target.status = 'running'
                const command: SessionCommand = {
                    id: (commands.at(-1)?.id ?? 0) + 1,
                    args: target.args,
                    text: 'uno ' + target.args.join(' '),
                    started: Date.now(),
                    ended: null,
                    status: 'running',
                    running: true,
                    lines: [],
                    stop() {
                        if (command.running) thisProject.toggle(target)
                    },
                }
                commands.push(command)
                if (commands.length > 200)
                    commands.splice(
                        commands.findIndex((c) => !c.running),
                        1,
                    )
                const tick = () => {
                    append(target)
                    command.lines.push(target.lines.at(-1)!)
                    if (command.lines.length > 5000) command.lines.shift()
                }
                tick()
                timers.set(
                    target.key,
                    setInterval(() => {
                        tick()
                        redraw()
                    }, 100),
                )
            }
            redraw()
        },
        async close() {
            this.kill()
        },
        kill() {
            for (const timer of timers.values()) clearInterval(timer)
            timers.clear()
        },
    }
    return thisProject
}
