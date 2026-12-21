import { relative } from 'node:path'
import { inset, widthOf, type Rect, type Frame } from 'tui'
import { installTarget, listBuilds } from '../../lib/builds.js'
import { dateText } from '../../tui/events.js'
import { theme } from '../../tui/theme.js'
import { storeKeyPlace } from '../../tui/places.js'
import { button } from '../components/Button.ts'
import { centered, label, row, rule } from '../components/Layout.ts'
import { createTable, type RecordRow } from '../components/Table.ts'
import { tabs } from '../components/Tabs.ts'
import type { Selection } from '../components/Selectable.ts'
import { storeTabs, type Navigation } from '../state/navigation.ts'
import type { Install } from '../state/run.ts'

interface Build {
    id: string
    platform: string
    status: string
    created: string
    version?: string
    buildNumber?: number
    format?: string
    target?: string
    distribution?: string
    signing?: string
    configuration?: string
    error?: { message: string }
    ipa?: string
    app?: string
    aab?: string
    apk?: string
    dir?: string
}

function record(build: Build, dir: string, submit: boolean): RecordRow {
    const failed = build.status !== 'built'
    const file = build.ipa ?? build.app ?? build.aab ?? build.apk ?? build.dir
    let type = build.platform === 'web' ? 'Site' : (build.format?.toUpperCase() ?? '—')
    if (build.platform === 'ios') {
        const kinds: Record<string, string> = {
            'app-development': 'App development',
            'ad-hoc': 'Ad hoc',
            'app-store': 'App Store',
            enterprise: 'Enterprise',
        }
        type =
            build.target === 'simulator'
                ? 'Simulator'
                : (kinds[build.distribution ?? ''] ?? 'Unsigned')
        if (build.configuration === 'debug') type += ', debug'
    }
    const name = build.platform === 'ios' ? 'iOS' : build.platform === 'android' ? 'Android' : 'Web'
    const version = String(build.version ?? '—'),
        number = String(build.buildNumber ?? '—')
    const cells = submit
        ? ['Local build', version, number, '']
        : [
              failed ? 'Failed' : 'Built',
              name,
              type,
              build.created ? dateText(build.created, { time: false }) : '—',
              version,
              number,
          ]
    return {
        cells,
        failed,
        detail: failed ? (build.error?.message ?? build.id) : file ? relative(dir, file) : build.id,
    }
}

// Run can open an existing artifact without building or signing it again.
export function createBuilds(
    dir: string | undefined,
    nav: Navigation,
    selection: Selection,
    run: (build: Install) => void,
) {
    const builds = createTable(),
        submits = createTable()
    let history: Build[] = []
    let records: RecordRow[] = []
    function refresh() {
        history = dir ? listBuilds(dir) : []
        records = history.map((build) => {
            const row = record(build, dir!, false)
            if (!row.failed) {
                const { platform, kinds } = installTarget(build)
                if (kinds)
                    row.action = {
                        label: 'Run',
                        press: () => run({ id: build.id, platform, kinds }),
                    }
            }
            return row
        })
    }
    function build(frame: Frame, body: Rect, more: () => void) {
        const area = inset(body, [body.rows < 7 ? 0 : 1, 2])
        let end = builds(frame, area, selection, records)
        if (!records.length) {
            const heading = 'Nothing is built yet'
            label(frame, centered(area, area.rows < 7 ? 2 : 3, heading), heading)
            if (area.rows >= 10) {
                const note = 'for iOS, Android or the web'
                const group = { ...centered(area, 5, note), columns: widthOf(note), rows: 2 }
                const line = centered(group, 0, '+ Build builds the app')
                button(frame, line, 'new-link', '+ Build', more, 'link')
                label(frame, row(line, 0, 7), ' builds the app', theme.text.tertiary)
                label(frame, row(group, 1), note, theme.text.tertiary)
            }
            end = Math.min(9, area.rows - 2)
            if (area.rows >= 8) rule(frame, row(area, end - 1))
        }
        const actions = row(area, Math.min(area.rows - 1, end + 1))
        button(frame, actions, 'build', '+ Build', more, 'tinted', { autoFocus: true })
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
    function submit(frame: Frame, body: Rect) {
        const below = tabs(frame, body, 'stores', storeTabs, nav.store, (next) => {
            nav.store = next
        })
        const area = inset(below, [below.rows < 7 ? 0 : 1, 2])
        const ios = nav.store === 'ios'
        const records = history
            .filter(
                (b) =>
                    b.status === 'built' &&
                    b.platform === nav.store &&
                    (ios
                        ? b.distribution === 'app-store' && b.ipa
                        : b.signing === 'keystore' && b.aab),
            )
            .map((b) => record(b, dir!, true))
        const offset = records.length ? 0 : 4
        if (!records.length) {
            const heading = 'Nothing to submit yet'
            label(frame, centered(area, 0, heading), heading)
            const note = ios ? ', and create an App Store release.' : ', and create an AAB release.'
            const line = centered(area, Math.min(2, area.rows - 1), 'Go to Build' + note)
            label(frame, line, 'Go to ', theme.text.tertiary)
            button(
                frame,
                row(line, 0, 6),
                'go-build',
                'Build',
                () => {
                    nav.tab = 'build'
                    refresh()
                },
                'link',
            )
            label(frame, row(line, 0, 11), note, theme.text.tertiary)
        }
        if (area.rows < offset + 2) return
        const end = submits(
            frame,
            { ...area, y: area.y + offset, rows: area.rows - offset },
            selection,
            records,
            true,
        )
        if (records.length) {
            const place = storeKeyPlace(nav.store)
            button(
                frame,
                row(area, end),
                'store-key',
                place.label,
                () => nav.openAccount(nav.store, place.section),
                'link',
            )
            label(
                frame,
                row(area, end + 2),
                'Use the Ink interface to upload to the store.',
                theme.text.tertiary,
            )
        }
    }
    return { refresh, build, submit }
}
