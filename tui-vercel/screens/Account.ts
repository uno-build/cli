import { center, inset, widthOf, type Frame, type Rect } from 'tui'
import { SECTIONS } from '../../tui/places.js'
import { theme } from '../../tui/theme.js'
import { tabs } from '../components/Tabs.ts'
import { button } from '../components/Button.ts'
import { image } from '../components/Image.ts'
import { centered, label, row, rule, pathLabel } from '../components/Layout.ts'
import { accountTabs, platforms, type Navigation } from '../state/navigation.ts'
import type { Project } from '../state/project.ts'
import type { Selection } from '../components/Selectable.ts'

const icon = new URL('../../tui/assets/cloud.png', import.meta.url)
const columns: Record<string, [string, number][]> = {
    profiles: [
        ['Profile', 11],
        ['Expires', 10],
        ['Devices', 7],
        ['Team', 10],
        ['Profile id', 10],
        ['Certificate id', 20],
    ],
    certificates: [
        ['Kind', 12],
        ['Expires', 10],
        ['Certificate id', 14],
        ['SHA-1', 40],
    ],
    'app-store-connect': [
        ['Key id', 10],
        ['Team', 10],
        ['Issuer', 36],
        ['Added', 10],
    ],
    keystores: [
        ['Expires', 10],
        ['Upload key SHA-256', 95],
    ],
    'service-account': [
        ['Service account', 32],
        ['Key id', 12],
        ['Added', 10],
    ],
}

export function account(
    frame: Frame,
    body: Rect,
    nav: Navigation,
    project: Project,
    selection: Selection,
    more: () => void,
) {
    const area = tabs(frame, body, 'account-tabs', accountTabs, nav.account!, (value) => {
        nav.account = value
    })
    if (nav.account === 'cloud') {
        const height = Math.min(16, Math.max(0, area.rows - 2))
        if (height > 0) image(frame, center({ ...area, rows: area.rows - 2 }, 32, height), icon)
        label(
            frame,
            centered(area, Math.floor((area.rows + height) / 2), 'Coming soon'),
            'Coming soon',
            theme.text.tertiary,
        )
        return
    }
    const sections = tabs(frame, area, 'platform', platforms, nav.platform, (next) =>
        nav.openAccount(next),
    )
    const items = SECTIONS[nav.platform].map((p) => ({ value: p.section, label: p.label }))
    const below = tabs(frame, sections, 'section', items, nav.section, (next) => {
        nav.section = next
    })
    const content = inset(below, [below.rows < 7 ? 0 : 1, 2])
    const grouped = nav.section === 'projects'
    const type = grouped ? (nav.platform === 'ios' ? 'profiles' : 'keystores') : nav.section
    if (content.rows >= 3) {
        let x = 0
        for (const [name, width] of columns[type]) {
            if (content.columns - x < widthOf(name)) break
            selection.cell(
                frame,
                row(content, 0, x, width),
                name.toUpperCase(),
                theme.text.tertiary,
            )
            x += width + 3
        }
        rule(frame, row(content, 1))
    }
    const showProject = grouped && !project.welcome && content.rows >= 5
    if (showProject) {
        selection.cell(
            frame,
            row(content, 3, 0, widthOf(project.name)),
            project.name,
            theme.highlight,
            theme.bg.page,
            true,
        )
        if (project.dir) {
            const rect = row(content, 3, widthOf(project.name) + 2)
            selection.cell(
                frame,
                rect,
                project.dir,
                theme.text.primary,
                theme.bg.page,
                false,
                pathLabel(project.dir, rect.columns),
            )
        }
    }
    const actions = row(content, Math.min(content.rows - 1, showProject ? 5 : 3))
    const create = grouped || type === 'certificates'
    if (create) button(frame, actions, 'create-key', '+ Create', more)
    button(frame, row(actions, 0, create ? 12 : 0), 'import-key', '+ Import', more)
    label(
        frame,
        row(content, actions.y - content.y + 2),
        'Manage credentials in the Ink interface.',
        theme.text.tertiary,
    )
}
