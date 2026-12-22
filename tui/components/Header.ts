import { symbols } from '../lib/symbols.js'
import { basename } from 'node:path'
import { widthOf, type Frame, type Rect } from 'tui'
import { theme } from '../lib/theme.js'
import type { Project } from '../state/project.ts'
import { button } from './Button.ts'
import { content, label, pathLabel, row } from './Layout.ts'
import type { Selection } from './Selectable.ts'

export function header(
    frame: Frame,
    area: Rect,
    project: Project,
    selection: Selection,
    account: boolean,
    toggle: () => void,
    note?: string,
) {
    const action = note ?? (account ? `${symbols.close} Close` : `${symbols.menu} uno`)
    const x = area.columns - widthOf(action) - 2
    const left = row(area, 0, 2, x - 4)
    if (account) label(frame, left, 'uno', theme.text.primary, theme.bg.page, true)
    else if (project.welcome)
        label(frame, left, 'No uno.config.json in this folder', theme.text.tertiary)
    else {
        const path = project.dir ?? ''
        const name = Math.min(
            widthOf(project.name),
            Math.max(1, left.columns - widthOf(basename(path)) - 3),
        )
        selection.cell(
            frame,
            row(left, 0, 0, name),
            project.name,
            theme.highlight,
            theme.bg.page,
            true,
        )
        const rest = row(left, 0, name + 2)
        selection.cell(
            frame,
            rest,
            path,
            theme.text.primary,
            theme.bg.page,
            false,
            pathLabel(path, rest.columns),
        )
    }
    if (note) label(frame, row(area, 0, x), note, theme.highlight)
    else
        button(
            frame,
            row(area, 0, x),
            account ? 'account-close' : 'account',
            action,
            toggle,
            'link',
            { autoFocus: account },
        )
    return content(frame, area)
}
