import { once } from 'node:events'
import { basename, join } from 'node:path'
import { existsSync } from 'node:fs'
import { session } from '../lib/session.js'
import { projectName } from '../../lib/projects.js'
import { Command, Runner } from '../lib/runner.js'
import type { KIND_COLORS } from '../lib/events.js'
import { runSpec } from './run.ts'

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

export interface RunSpec {
    platform: 'web' | 'ios' | 'android' | 'macos'
    os?: string
    key: string
    label: string
    detail: string
    args: string[]
}

export interface Target extends RunSpec {
    lines: LogLine[]
    status: string
}

export interface Project {
    name: string
    dir?: string
    welcome?: boolean
    commands: SessionCommand[]
    create?: (args: string[], title: string) => void
    creation?: Omit<Target, 'platform'>
    targets: Target[]
    builder?: Runner
    submitter?: Runner
    redraw: () => void
    execute?: <T>(
        args: string[],
        signal: AbortSignal,
        env?: Record<string, string>,
    ) => Promise<{ data: T; warnings: { text: string; hint?: string }[] }>
    start: (target: RunSpec) => void
    stop: (target: Target) => void
    close: () => Promise<void>
    kill: () => void
}

export interface Device {
    platform: 'ios' | 'android'
    kind: string
    name: string
    udid: string
    booted?: boolean
    os?: string
}

// A runner target owns its log and the command to replay. A device scan only
// supplies choices for the open dialog, never the list of existing runs.
export function openProject(dir: string, redraw: () => void): Project {
    const runner = new Runner(dir)
    const builder = new Runner(dir)
    const submitter = new Runner(dir)
    builder.on('change', redraw)
    submitter.on('change', redraw)
    const pending = new Set<Command>()
    let closed = false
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
        targets: [],
        builder,
        submitter,
        redraw,
        async execute<T>(args: string[], signal: AbortSignal, env?: Record<string, string>) {
            signal.throwIfAborted()
            if (closed) throw new Error('Project closed')
            const command = new Command({ args, cwd: dir, env, detached: true })
            const stop = () => command.stop()
            pending.add(command)
            signal.addEventListener('abort', stop)
            command.on('change', redraw)
            try {
                const done = once(command, 'close')
                command.start()
                await done
                signal.throwIfAborted()
                if (closed || command.status === 'stopped') throw new Error('Stopped')
                if (!command.gotResult || command.status === 'failed') {
                    throw new Error(
                        command.error?.message ??
                            command.failure ??
                            'No result from uno ' + args[0],
                        { cause: command.error },
                    )
                }
                return { data: command.result as T, warnings: command.warnings }
            } finally {
                pending.delete(command)
                signal.removeEventListener('abort', stop)
                command.off('change', redraw)
            }
        },
        start({ key, label, detail, args, platform, os }) {
            if (!closed) runner.start({ key, label, detail, args, platform, os, env: undefined })
        },
        stop(target) {
            runner.stop(target.key)
        },
        async close() {
            closed = true
            const done = [...pending].filter((c) => c.running).map((c) => once(c, 'close'))
            for (const command of pending) command.stop()
            await Promise.all([runner.stopAll(), builder.stopAll(), submitter.stopAll(), ...done])
            session.off('change', redraw)
            builder.off('change', redraw)
            submitter.off('change', redraw)
            Runner.all.delete(submitter)
            Runner.all.delete(builder)
            Runner.all.delete(runner)
        },
        kill() {
            for (const command of pending) command.kill()
            runner.killAll()
            builder.killAll()
            submitter.killAll()
        },
    }
    session.on('change', redraw)
    runner.on('change', () => {
        project.creation = runner.targets.get('create')
        project.targets = [...runner.targets.values()].filter((t) => t.key !== 'create')
        redraw()
    })
    return project
}

// The demo never starts a subprocess. Exercise the same 5,000-line
// window as Runner, including the case where a new line evicts the oldest one.
export function demoProject(redraw: () => void): Project {
    const targets: Target[] = [
        runSpec(),
        runSpec({
            device: { platform: 'ios', kind: 'simulator', name: 'iPhone 16', udid: 'demo-ios' },
        }),
        runSpec({
            device: {
                platform: 'android',
                kind: 'emulator',
                name: 'Pixel 9',
                udid: 'demo-android',
            },
        }),
    ].map((spec) => ({ ...spec, status: 'idle', lines: [] }))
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
        redraw,
        stop(target) {
            if (timers.has(target.key)) {
                clearInterval(timers.get(target.key))
                timers.delete(target.key)
                target.status = 'stopped'
                const current = commands.findLast((c) => c.args === target.args)!
                current.status = 'stopped'
                current.ended = Date.now()
                current.running = false
                redraw()
            }
        },
        start(spec) {
            const target = targets.find((t) => t.key === spec.key)!
            if (timers.has(target.key)) thisProject.stop(target)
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
                    if (command.running) thisProject.stop(target)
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
