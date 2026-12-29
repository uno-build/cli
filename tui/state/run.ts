import { symbols } from '../lib/symbols.js'
import { ARGS, deviceOption, devicesOfKinds, setDevices } from '../../commands/run/args.mjs'
import { check } from '../../lib/args.js'
import { appIdArg } from '../lib/app-id.js'
import type { Choice } from '../components/Dialog.ts'
import type { Device, Project, RunSpec } from './project.ts'

export interface Install {
    id: string
    platform: RunSpec['platform']
    kinds: string[]
}

interface Step {
    badge: string
    description: string
    items?: Choice[]
    draft?: string
    placeholder?: string
    warning?: string
    error?: string
    busy?: string
    controller?: AbortController
    failure?: string
    accept?: (value: string) => void
}

export const platforms: Choice[] = [
    { value: 'web', label: 'Web' },
    { value: 'android', label: 'Android' },
    { value: 'ios', label: 'iOS' },
    { value: 'macos', label: 'macOS' },
]

export function runSpec({
    device,
    team,
    build,
    local = 'web',
}: {
    local?: 'web' | 'macos'
    device?: Device
    team?: string
    build?: string
} = {}): RunSpec {
    const args = ['run']
    if (build) args.push('--build', build)
    if (!device)
        return {
            key: local,
            platform: local,
            label: local === 'macos' ? 'macOS' : 'Web',
            detail: local === 'macos' ? 'This Mac' : 'Browser',
            args: [...args, '--platform', local],
        }
    const { platform, udid, name, kind, os } = device
    args.push('--platform', platform, '--device', udid)
    if (team) args.push('--team', team)
    return {
        key: platform + ':' + udid,
        platform,
        os,
        label: name,
        detail: kind.charAt(0).toUpperCase() + kind.slice(1),
        args,
    }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Keep the choices and pending command with the question that owns them. Going
// back invalidates its result even if the child has already started to exit.
export function createRunDialog(project: Project, launch: (spec: RunSpec) => void) {
    const steps: Step[] = []
    let install: Install | undefined
    let discovery: AbortController | undefined
    let notice = ''

    function back() {
        steps.pop()?.controller?.abort()
    }

    function cancel() {
        while (steps.length) back()
        discovery?.abort()
        discovery = undefined
        notice = ''
    }

    function start(spec: RunSpec) {
        cancel()
        launch(spec)
    }

    async function scan() {
        if (!project.execute || discovery) return
        const controller = new AbortController()
        discovery = controller
        notice = `Looking for devices${symbols.pending}`
        try {
            const {
                data: { devices },
            } = await project.execute<{ devices?: Device[] }>(['devices'], controller.signal)
            if (controller.signal.aborted) return
            const count = devices?.length ?? 0
            notice = count + (count === 1 ? ' mobile target found' : ' mobile targets found')
        } catch (error) {
            if (controller.signal.aborted) return
            notice = message(error)
        } finally {
            if (discovery === controller) {
                discovery = undefined
                project.redraw()
            }
        }
    }

    function open(build?: Install) {
        cancel()
        install = build
        if (build) {
            if (build.platform === 'web' || build.platform === 'macos')
                start(runSpec({ build: build.id, local: build.platform }))
            else void devices(build.platform)
            return
        }
        steps.push({
            badge: 'Platform',
            description: ARGS.platform.description,
            items: platforms,
            accept(value) {
                if (value === 'web' || value === 'macos') start(runSpec({ local: value }))
                else void devices(value as Device['platform'])
            },
        })
    }

    async function devices(platform: Device['platform']) {
        const step: Step = {
            badge: 'Device',
            description: ARGS.device.description,
            busy: `Looking for devices${symbols.pending}`,
        }
        steps.push(step)
        if (!project.execute) {
            // The demo only offers its in-memory targets.
            const targets = project.targets.filter((t) => t.platform === platform)
            step.items = targets.map((t) => ({
                value: t.key,
                label: t.label,
                hint: '(' + t.detail + ')',
            }))
            step.accept = (key) => start(targets.find((t) => t.key === key)!)
            step.busy = undefined
            return
        }
        step.controller = new AbortController()
        const { signal } = step.controller
        try {
            const { data: result } = await project.execute<{ devices?: Device[] }>(
                ['devices', '--platform', platform],
                signal,
            )
            if (signal.aborted) return
            const found = (result.devices ?? []).filter((device) => device.platform === platform)
            // Use the same labels, boot state, OS versions and compatibility
            // checks as uno run, without synchronously probing either SDK.
            setDevices(platform, found)
            const list: Device[] = install ? devicesOfKinds(platform, install.kinds) : found
            step.items = install
                ? list.map((device) => deviceOption(platform, device))
                : ARGS.device.options({ platform })
            step.accept = (udid) => {
                const device = list.find((device) => device.udid === udid)!
                if (install || platform !== 'ios' || device.kind !== 'device') {
                    start(runSpec({ device, build: install?.id }))
                } else teams(device)
            }
        } catch (error) {
            step.failure = message(error)
        } finally {
            if (!signal.aborted) {
                step.busy = undefined
                project.redraw()
            }
        }
    }

    function teams(device: Device) {
        const step: Step = { badge: 'Team', description: ARGS.team.description }
        steps.push(step)
        try {
            step.items = ARGS.team.options()
            step.accept = (team) => appId(device, team)
        } catch (error) {
            step.failure = message(error)
        }
    }

    function appId(device: Device, team: string) {
        const answers = { platform: device.platform, device: device.udid, team }
        const controller = new AbortController()
        const arg = appIdArg(() => true, {
            dir: project.dir,
            team: () => team,
            execute: (args: string[]) => project.execute!(args, controller.signal),
        })
        const step: Step = {
            badge: 'App id',
            description: arg.description,
            warning: arg.warning,
            controller,
        }
        const run = () => start(runSpec({ device, team }))
        try {
            if (!arg.when(answers)) return run()
            step.placeholder = arg.placeholder(answers)
            step.accept = async (value) => {
                const valid = check('app-id', arg, value, answers)
                if (valid !== true) {
                    step.error = String(valid)
                    return
                }
                step.busy = arg.confirm.text + symbols.pending
                step.error = undefined
                try {
                    await arg.confirm.run(value, answers)
                } catch (error) {
                    step.error = message(error)
                }
                if (controller.signal.aborted) return
                step.busy = undefined
                if (!step.error) run()
                project.redraw()
            }
        } catch (error) {
            step.failure = message(error)
        }
        steps.push(step)
    }

    return {
        open,
        back,
        cancel,
        scan,
        get notice() {
            return notice
        },
        get current() {
            return steps.at(-1)
        },
        get note() {
            return install ? 'uno run --build ' + install.id : 'uno run'
        },
        get answers(): [string, string][] {
            return steps.slice(0, -1).map((step) => {
                const item = step.items?.find((i) => i.value === step.draft)
                return [
                    step.badge,
                    item ? item.label + (item.hint ? ' ' + item.hint : '') : (step.draft ?? ''),
                ]
            })
        },
    }
}
