import { inset, widthOf, type Frame, type Rect } from 'tui'
import { openBrowser } from '../../lib/browser.js'
import { storeKeyPlace } from '../../tui/places.js'
import {
    pendingActions,
    pendingBuilds,
    pendingRow,
    releaseRow,
    uploadedRow,
} from '../../tui/submit.js'
import { theme } from '../../tui/theme.js'
import { button } from '../components/Button.ts'
import { centered, label, row } from '../components/Layout.ts'
import type { Selection } from '../components/Selectable.ts'
import { createTable, type RecordRow, type TableAction } from '../components/Table.ts'
import { tabs } from '../components/Tabs.ts'
import { storeTabs, type Navigation, type Platform } from '../state/navigation.ts'
import type { Project } from '../state/project.ts'
import { createStores } from '../state/submit.ts'
import type { createBuilds } from './Build.ts'

interface Link {
    label: string
    onPress: () => void
}

function link(action: Link): TableAction {
    return { label: action.label, variant: 'link', press: action.onPress }
}

// The shared rows use named cells. The table reserves the last one for
// Submit or Cancel, with the path, credential link and log on the next line.
function record(
    key: string,
    value: ReturnType<typeof pendingRow | typeof uploadedRow | typeof releaseRow>,
): RecordRow {
    const { cells, second, mark, colors } = value
    const reason = 'reason' in value && value.reason
    const row: RecordRow = {
        key,
        mark,
        cells: [
            reason ? "Can't submit" : cells.status,
            String(cells.version),
            String(cells.build),
            '',
        ],
        statusColor: colors.status,
        detail: '',
    }
    if (reason) {
        row.detail = reason
        row.detailColor = theme.highlight
    } else if ('file' in second) {
        row.path = second.path
        row.detail = second.path + (second.size ? ' · ' + second.size : '')
    } else {
        row.detail = second.text
        if ('color' in second) row.detailColor = second.color
        if ('link' in second && second.link) row.actions = [link(second.link)]
    }
    return row
}

export function createSubmit(
    project: Project,
    nav: Navigation,
    selection: Selection,
    builds: ReturnType<typeof createBuilds>,
    showLog: (id: number) => void,
) {
    const stores = createStores(project)
    const tables = { ios: createTable(), android: createTable() }
    const { dir, submitter } = project

    function draw(frame: Frame, body: Rect) {
        const platform = nav.store
        const ios = platform === 'ios'
        const below = tabs(frame, body, 'stores', storeTabs, platform, (next) => {
            nav.store = next
        })
        const area = inset(below, [below.rows < 7 ? 0 : 1, 2])
        const store = stores.read(platform)
        const context = {
            dir,
            submits: submitter ? [...submitter.targets.values()] : [],
            checking: !!store.loading,
            uploaded: store.data?.builds,
            versionCodes: store.data?.versionCodes,
            hasKey: store.hasKey,
            onAccount: (place: { platform: Platform; section: string }) =>
                nav.openAccount(place.platform, place.section),
            onLogs: showLog,
            onSubmit: stores.upload,
            onCancel: (key: Platform) => submitter?.stop(key),
        }
        const pending = pendingBuilds(builds.forSubmit(), platform, context)
        const records: RecordRow[] = pending.map((build: { key: string }) => {
            const row = record(build.key, pendingRow(build, context))
            const { action, key, log, reveal } = pendingActions(build, context)
            if (action)
                row.primary = {
                    label: action.label,
                    press: action.onPress,
                    variant: action.variant === 'danger' ? 'danger' : 'tinted',
                    disabled: action.disabled,
                }
            if (reveal && row.path) row.reveal = reveal.onPress
            if (key) (row.actions ??= []).push(link(key))
            if (log) (row.actions ??= []).push(link(log))
            return row
        })
        for (const build of store.data?.builds ?? []) {
            const row = record(build.id, uploadedRow(build))
            const url = build.url
            if (url) row.version = () => openBrowser(url)
            records.push(row)
        }
        for (const release of store.data?.releases ?? []) {
            records.push(
                record(release.track + ':' + release.versionCodes.join(','), releaseRow(release)),
            )
        }

        const missing = store.appId && !store.hasKey && !pending.length
        const footer = store.error
            ? store.error.hint && area.rows > 4
                ? 2
                : 1
            : missing || store.loading
              ? 1
              : 0
        const height = area.rows - footer
        let offset = 0
        if (!pending.length && (!records.length || height >= 7)) {
            const heading = 'Nothing to submit yet'
            const note = ios ? ', and create an App Store release.' : ', and create an AAB release.'
            const y = height >= 4 ? 2 : Math.max(0, Math.min(1, height - 1))
            if (y) label(frame, centered(area, 0, heading), heading)
            const line = centered(area, y, 'Go to Build' + note)
            label(frame, line, 'Go to ', theme.text.tertiary)
            button(
                frame,
                row(line, 0, 6),
                'go-build',
                'Build',
                () => {
                    nav.tab = 'build'
                    builds.refresh()
                },
                'link',
            )
            label(frame, row(line, 0, 11), note, theme.text.tertiary)
            offset = y + 2
        }
        if (height - offset >= 2) {
            tables[platform](
                frame,
                { ...area, y: area.y + offset, rows: height - offset },
                selection,
                records,
                true,
            )
        }
        if (store.error) {
            const message = store.error.message
            selection.cell(
                frame,
                row(area, height, 0, area.columns - 9),
                message,
                theme.status.danger,
            )
            button(frame, row(area, height, area.columns - 7), 'retry-list', 'Retry', () =>
                stores.retry(platform),
            )
            if (footer === 2) selection.cell(frame, row(area, height + 1), store.error.hint!)
        } else if (missing) {
            const place = storeKeyPlace(platform)
            const prefix = ios ? 'To list builds, add an ' : 'To list releases, add a '
            const line = centered(area, height, prefix + place.label)
            label(frame, line, prefix)
            button(
                frame,
                row(line, 0, widthOf(prefix)),
                'store-key',
                place.label,
                () => nav.openAccount(platform, place.section),
                'link',
            )
        } else if (store.loading) {
            const message = ios ? 'Asking App Store Connect…' : 'Asking Google Play…'
            label(frame, centered(area, height, message), message)
        }
    }

    return { draw, close: stores.close, leave: stores.leave }
}
