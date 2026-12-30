import { symbols } from '../lib/symbols.js'
import { inset, widthOf, type Rect, type Frame } from 'tui'
import { installTarget, listBuilds } from '../../lib/builds.js'
import { builtFile, historyId, mergeBuilds, resultOf, shownPath, sizeOf } from '../lib/build.js'
import { dateText } from '../lib/events.js'
import { theme } from '../lib/theme.js'
import { errorPlace } from '../lib/places.js'
import { canReveal, reveal } from '../lib/reveal.js'
import { button } from '../components/Button.ts'
import { centered, label, row, rule } from '../components/Layout.ts'
import { createTable, type RecordRow } from '../components/Table.ts'
import type { Selection } from '../components/Selectable.ts'
import { createBuildDialog } from '../state/build.ts'
import type { Navigation, Platform, StorePlatform } from '../state/navigation.ts'
import type { Project } from '../state/project.ts'
import type { Install } from '../state/run.ts'

interface Build {
    key: string
    id?: string
    status: string
    label: string
    type: string
    store?: StorePlatform
    created?: string
    started?: number
    error?: { code: string; message: string }
    commands?: { step?: string; failure?: string; error?: Build['error'] }[]
}

const captions: Record<string, string> = {
    running: `Building${symbols.pending}`,
    stopping: `Cancelling${symbols.pending}`,
    stopped: 'Cancelled',
    exited: 'Built',
    failed: 'Failed',
}

export function createBuilds(
    project: Project,
    nav: Navigation,
    selection: Selection,
    run: (build: Install) => void,
) {
    const { dir, builder } = project
    let builds = createTable()
    const deleting = new Set<string>()
    const dialog = createBuildDialog(project, nav, () => {
        builds = createTable()
        deletionError = ''
        refresh()
    })
    let entries: Build[] = []
    let records: RecordRow[] = []
    let latest: Build | undefined
    let status: string | undefined
    let step: string | undefined
    let deletionError = ''
    let activeUploads = 0
    const uploading = (build: Build) => {
        const target = project.submitter?.targets.get(build.store)
        return target?.command && target.build === build.key
    }

    async function remove(build: Build) {
        if (!builder || !project.execute || deleting.has(build.key) || uploading(build)) return
        const id = build.id ?? historyId(build)
        deleting.add(build.key)
        deletionError = ''
        if (id) refresh()
        try {
            if (id)
                await project.execute(
                    ['builds', '--action', 'delete', '--id', id],
                    new AbortController().signal,
                )
            builder.forget(build.key)
        } catch (error) {
            deletionError = error instanceof Error ? error.message : String(error)
        } finally {
            deleting.delete(build.key)
            refresh()
            project.redraw()
        }
    }

    function record(build: Build): RecordRow {
        const data = resultOf(build)
        const file = builtFile(build)
        const last = build.commands?.at(-1)
        const error = last?.error ?? build.error
        const created = data?.created ?? build.created ?? build.started
        const actions: NonNullable<RecordRow['actions']> = []
        const row: RecordRow = {
            status: build.status,
            actions,
            detail: last?.step ?? '',
            cells: [
                captions[build.status],
                build.label,
                build.type,
                created ? dateText(created, { time: false }) : '—',
                String(data?.version ?? '—'),
                String(data?.buildNumber ?? '—'),
            ],
        }
        if (build.status === 'running') {
            actions.push({
                label: 'Cancel',
                variant: 'danger',
                press: () => builder?.stop(build.key),
            })
            return row
        }
        if (build.status === 'stopping') return row
        if (build.status === 'failed') {
            row.detail = error?.message ?? last?.failure ?? build.id ?? 'Build failed'
            const place = errorPlace(error)
            if (place)
                actions.push({
                    label: place.label,
                    variant: 'link',
                    press: () => nav.openAccount(place.platform as Platform, place.section),
                })
        }
        if (file && build.status === 'exited') {
            row.path = shownPath(dir, file)
            row.size = sizeOf(data, file) ?? undefined
            if (canReveal()) row.reveal = () => reveal(file)
            const target = installTarget(data)
            const id = build.id ?? historyId(build)
            if (id && 'kinds' in target) {
                const { platform, kinds } = target
                actions.push({ label: 'Run', press: () => run({ id, platform, kinds }) })
            }
        }
        if (deleting.has(build.key)) {
            row.detail = `Deleting${symbols.pending}`
            row.path = undefined
            row.reveal = undefined
            row.actions = []
        } else
            actions.push({
                label: 'Delete',
                variant: 'danger',
                disabled: !!uploading(build),
                press: () => void remove(build),
            })
        return row
    }

    function refresh() {
        const jobs: Build[] = builder ? [...builder.targets.values()] : []
        latest = jobs.at(-1)
        status = latest?.status
        step = latest?.commands?.at(-1)?.step
        entries = mergeBuilds(dir ? listBuilds(dir) : [], jobs)
        activeUploads = project.submitter?.active.length ?? 0
        records = entries.map(record).reverse()
        selection.clear()
    }

    // Only the newest job can be active. Read disk again on completion, not
    // on every log line or tick of the progress spinner.
    function sync() {
        if (latest?.status !== status) refresh()
        else if (latest && step !== latest.commands?.at(-1)?.step) {
            step = latest.commands?.at(-1)?.step
            records[0] = record(latest)
        }
    }

    function build(frame: Frame, body: Rect) {
        sync()
        if (activeUploads !== (project.submitter?.active.length ?? 0)) refresh()
        const disabled = !builder || builder.active.length > 0
        const area = inset(body, [body.rows < 7 ? 0 : 1, 2])
        let end = builds(frame, area, selection, records)
        if (!records.length) {
            const heading = 'Nothing is built yet'
            label(frame, centered(area, area.rows < 7 ? 2 : 3, heading), heading)
            if (area.rows >= 10) {
                const note = 'for iOS, Android, macOS or the web'
                const group = { ...centered(area, 5, note), columns: widthOf(note), rows: 2 }
                const line = centered(group, 0, '+ Build builds the app')
                button(frame, line, 'new-link', '+ Build', dialog.open, 'link', { disabled })
                label(frame, row(line, 0, 7), ' builds the app', theme.text.tertiary)
                label(frame, row(group, 1), note, theme.text.tertiary)
            }
            end = Math.min(9, area.rows - 2)
            if (area.rows >= 8) rule(frame, row(area, end - 1))
        }
        const actions = row(area, Math.min(area.rows - 1, end + 1))
        button(frame, actions, 'build', '+ Build', dialog.open, 'tinted', {
            autoFocus: true,
            disabled,
        })
        if (!builder)
            label(frame, row(actions, 0, 12), 'Open a project to build.', theme.text.tertiary)
        if (deletionError)
            label(
                frame,
                row(actions, 0, 12, actions.columns - 28),
                deletionError,
                theme.status.danger,
            )
        if (records.length) {
            const count = records.length + (records.length === 1 ? ' build' : ' builds')
            label(
                frame,
                row(actions, 0, actions.columns - widthOf(count)),
                count,
                theme.text.tertiary,
            )
        }
    }

    return {
        refresh,
        build,
        dialog,
        forSubmit() {
            sync()
            return entries.filter((entry) => !deleting.has(entry.key))
        },
    }
}
