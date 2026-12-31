import { symbols } from '../lib/symbols.js'
import { cloudIcon as icon } from '../assets.ts'
import { basename } from 'node:path'
import { center, inset, widthOf, type Frame, type Rect } from 'tui'
import { certificateUrl, profileUrl } from '../../lib/apple.js'
import { credentialGuide } from './CredentialGuide.ts'
import {
    CERTIFICATE_KINDS,
    DISTRIBUTION_LABELS,
    TEAM_KEYS_PAGE,
    certificatePlatforms,
    keysPage,
} from '../lib/credentials.js'
import { dateText } from '../lib/events.js'
import { SECTIONS } from '../lib/places.js'
import { canReveal, reveal } from '../lib/reveal.js'
import { theme } from '../lib/theme.js'
import { tabs } from '../components/Tabs.ts'
import { button } from '../components/Button.ts'
import { image } from '../components/Image.ts'
import { centered, label, row, rule, pathLabel } from '../components/Layout.ts'
import { createList } from '../components/ScrollView.ts'
import type { Selection } from '../components/Selectable.ts'
import { accountTabs, platforms, type Navigation } from '../state/navigation.ts'
import {
    createCredentials,
    sectionOf,
    type Section,
    type Credential,
    type Entry,
} from '../state/credentials.ts'
import type { Project } from '../state/project.ts'

const columns: Record<Section, [string, number][]> = {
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
        ['Platform', 10],
        ['Expires', 10],
        ['Certificate id', 14],
        ['SHA-1', 40],
    ],
    apiKeys: [
        ['Key id', 10],
        ['Team', 10],
        ['Issuer', 36],
        ['Added', 10],
    ],
    keystores: [
        ['Expires', 10],
        ['Upload key SHA-256', 95],
    ],
    serviceAccountKeys: [
        ['Service account', 15],
        ['Key id', 12],
        ['Added', 10],
    ],
}

interface Cell {
    text: string
    value?: string
    color?: string
    url?: string
    bold?: boolean
    warning?: string
}

function appleId(
    type: 'certificate' | 'profile',
    id?: string,
    status?: string,
    missing = false,
): Cell {
    if (status && ['revoked', 'invalid', 'deleted', 'expired'].includes(status))
        return {
            text: status[0].toUpperCase() + status.slice(1),
            value: id,
            color: theme.status.danger,
        }
    if (!id)
        return missing
            ? { text: 'No .p12', color: theme.status.warning }
            : { text: status === 'no_key' ? 'No key' : '–', color: theme.text.disabled }
    return {
        text: id,
        warning: missing ? ' · No .p12' : undefined,
        value: id,
        url: type === 'certificate' ? certificateUrl(id) : profileUrl(id),
    }
}

function cells(section: Section, item: Credential): Cell[] {
    const date = (value?: string) => ({ text: value ? dateText(value, { time: false }) : '–' })
    const empty = { text: '–', value: '', color: theme.text.disabled }
    switch (section) {
        case 'profiles': {
            const distribution = item.distribution ?? ''
            const labels: Record<string, string> = DISTRIBUTION_LABELS
            return [
                { text: labels[distribution] ?? distribution },
                date(item.expires),
                ['app-development', 'ad-hoc'].includes(distribution)
                    ? { text: String(item.devices?.length ?? 0) }
                    : empty,
                item.team ? { text: item.team } : empty,
                appleId('profile', item.appleId, item.status),
                appleId(
                    'certificate',
                    item.certificateAppleId,
                    item.certificateStatus,
                    !item.certificate,
                ),
            ]
        }
        case 'certificates': {
            const kinds: Record<string, string> = CERTIFICATE_KINDS
            return [
                { text: kinds[item.kind ?? ''] ?? item.name ?? '–' },
                { text: certificatePlatforms(item) },
                date(item.expires),
                appleId('certificate', item.appleId, item.status),
                { text: item.sha1 ?? '–' },
            ]
        }
        case 'apiKeys':
            return [
                { text: item.keyId ?? '–', url: TEAM_KEYS_PAGE },
                item.team ? { text: item.team } : empty,
                { text: item.issuerId ?? '–' },
                date(item.created),
            ]
        case 'serviceAccountKeys':
            return [
                { text: item.email ?? '–', color: theme.highlight, bold: true },
                {
                    text: item.keyId?.slice(0, 12) ?? '–',
                    value: item.keyId,
                    url:
                        item.clientId && item.projectId
                            ? keysPage({ clientId: item.clientId, projectId: item.projectId })
                            : undefined,
                },
                date(item.created),
            ]
        case 'keystores':
            return [date(item.expires), { text: item.sha256 ?? '–' }]
    }
}

// Keep Export and Remove beside their credential. On small screens reduce
// detail before clipping either action or the two Apple status columns.
function layout(section: Section, width: number, rows: Entry[]) {
    const fields = columns[section].map(([title, size], index) => ({ title, size, index }))
    if (section === 'serviceAccountKeys')
        for (const { item } of rows)
            fields[0].size = Math.max(fields[0].size, widthOf(item?.email ?? ''))
    const available = width - 17
    let gap = 3
    const total = (spacing = gap) => fields.reduce((sum, field) => sum + field.size + spacing, 0)
    if (section === 'profiles') {
        if (total() > available) fields[5].size = 14
        for (const index of [2, 3, 1]) {
            if (total() <= available) break
            fields.splice(
                fields.findIndex((field) => field.index === index),
                1,
            )
        }
    }
    // On small terminals a key's identity matters more than when it was added.
    if (section === 'serviceAccountKeys' && available < 48) fields.pop()
    if (section === 'apiKeys' && available < 46) fields.pop()
    if (section === 'certificates') {
        // Keep the platform and Apple status. A fingerprint needs at least eight characters.
        const [, , , id, fingerprint] = fields
        if (total(1) - fingerprint.size + 8 > available) {
            fields.pop()
            if (total(1) > available) {
                id.title = 'Cert id'
                id.size = 10
                if (total(1) > available) fields.splice(2, 1)
            }
        }
        while (gap > 1 && total() > available) gap--
    }
    const flexible =
        section === 'serviceAccountKeys'
            ? fields[0]
            : section === 'apiKeys'
              ? fields[2]
              : fields.at(-1)!
    if (total() - flexible.size + Math.min(flexible.size, 12) > available) gap = 1
    flexible.size -= Math.max(0, total() - available)
    let x = 0
    const positioned = fields.map((field) => {
        const column = { ...field, x }
        x += field.size + gap
        return column
    })
    return { fields: positioned, actions: x }
}

type Line = 'space' | 'rule' | { header: Entry } | { entry: Entry; index: number }

function tableLines(rows: Entry[], height: number) {
    const lines: Line[] = ['space']
    rows.forEach((entry, index) => {
        const previous = rows[index - 1]
        if (entry.owner !== previous?.owner || entry.team !== previous?.team) {
            if (index) lines.push('space', 'rule', 'space')
            lines.push({ header: entry }, 'space')
        } else if (!entry.item) lines.push('space')
        lines.push({ entry, index })
    })
    lines.push('space')
    // Keep a project and its actions together when the padding alone causes overflow.
    const compact = height < 5 || (lines.length > height && rows.length <= height)
    const visible = compact ? lines.filter((line) => line !== 'space') : lines
    const positions: number[] = []
    visible.forEach((line, y) => {
        if (typeof line !== 'string' && 'entry' in line) positions.push(y)
    })
    return { lines: visible, positions }
}

export function createAccount(project: Project, nav: Navigation, selection: Selection) {
    const state = createCredentials(project, nav)
    let list = createList()
    let selected = 0
    let previous: Section | undefined

    function draw(frame: Frame, body: Rect) {
        const compact = body.rows < 10
        const area = tabs(
            frame,
            body,
            'account-tabs',
            accountTabs,
            nav.account!,
            (value) => {
                nav.account = value
            },
            compact,
        )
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
        const sections = tabs(
            frame,
            area,
            'platform',
            platforms,
            nav.platform,
            (next) => nav.openAccount(next),
            compact,
        )
        const items = SECTIONS[nav.platform].map((p) => ({ value: p.section, label: p.label }))
        const below = tabs(frame, sections, 'section', items, nav.section, (next) => {
            nav.section = next
        })
        const content = inset(below, [below.rows < 7 ? 0 : 1, 2])
        const section = sectionOf(nav)
        if (previous !== section) {
            previous = section
            list = createList()
            selected = 0
        }
        if (!project.dir) {
            label(frame, row(content), 'Open a project to manage credentials.', theme.text.tertiary)
            return
        }
        const { rows, busy, message, note, disabled } = state.read(section)
        const grouped = section === 'keystores' || section === 'profiles'
        const extra =
            message?.hint || message?.exported?.passwordFile || message?.exported?.issuerId
        const breakLink =
            message?.place &&
            widthOf(message.text) + widthOf(message.place.label) + 2 > content.columns
        const footer =
            busy || message || note
                ? !busy && (extra || breakLink) && content.rows >= 5
                    ? 2
                    : 1
                : 0
        const room = content.rows - footer
        function add(rect: Rect, entry?: Entry, focusable = true) {
            const create = grouped || section === 'certificates'
            const suffix = entry?.owner?.id ?? section
            if (create)
                button(
                    frame,
                    rect,
                    'create-' + suffix,
                    '+ Create',
                    () => state.start('create', entry),
                    'tinted',
                    { disabled, focusable },
                )
            button(
                frame,
                row(rect, 0, create ? (grouped ? 12 : 11) : 0),
                'import-' + suffix,
                '+ Import',
                () => state.start('import', entry),
                'tinted',
                { disabled, focusable },
            )
        }

        let used = 0
        if (!rows.length) {
            const height = grouped ? room : Math.max(0, room - 1)
            used = credentialGuide(frame, { ...content, rows: height }, section, selection)
            if (!grouped) {
                const y = Math.min(used + 1, room - 1)
                add(row(content, y))
                used = y + 1
            }
        } else {
            const { fields, actions } = layout(section, content.columns, rows)
            const top = room >= 6 ? 2 : 0
            if (top) {
                for (const { title, x, size } of fields)
                    selection.cell(
                        frame,
                        row(content, 0, x, size),
                        title.toUpperCase(),
                        theme.text.tertiary,
                    )
                rule(frame, row(content, 1))
            }
            const bottom = grouped ? 0 : room >= 9 ? 3 : 1
            const height = Math.max(1, room - top - bottom)
            const { lines, positions } = tableLines(rows, height)
            selected = Math.min(selected, rows.length - 1)
            const bodyRect = {
                ...content,
                y: content.y + top,
                rows: Math.min(height, lines.length),
            }
            list(frame, bodyRect, {
                id: 'credential-list-' + section,
                index: positions[selected],
                count: lines.length,
                loop: false,
                highlightOnFocus: true,
                skip(i) {
                    const line = lines[i]
                    return typeof line === 'string' || 'header' in line
                },
                choose(i) {
                    const line = lines[i]
                    if (typeof line !== 'string' && 'entry' in line) selected = line.index
                    selection.clear()
                },
                onScroll: selection.clear,
                draw(rect, i, bg) {
                    const line = lines[i]
                    if (line === 'space') return
                    if (line === 'rule') return rule(frame, rect)
                    if ('header' in line) {
                        const { owner, team } = line.header
                        const name = owner?.name ?? team?.name ?? team?.id ?? ''
                        selection.cell(frame, rect, name, theme.highlight, bg, true)
                        const rest = row(rect, 0, widthOf(name) + 2)
                        if (owner?.path)
                            selection.cell(
                                frame,
                                rest,
                                owner.path,
                                theme.text.primary,
                                bg,
                                false,
                                pathLabel(owner.path, rest.columns),
                            )
                        else if (team?.name)
                            selection.cell(frame, rest, team.id, theme.text.primary, bg)
                        return
                    }
                    const { entry, index } = line
                    const { owner, item } = entry
                    const focusable = index === selected
                    if (!item) {
                        if (owner?.id) add(rect, entry, focusable)
                        else
                            selection.cell(
                                frame,
                                rect,
                                'No id in its uno.config.json, which its credentials are kept by.',
                                theme.status.warning,
                                bg,
                            )
                        return
                    }
                    const values = cells(section, item)
                    for (const { index, x, size } of fields) {
                        const cell = values[index]
                        const area = row(rect, 0, x, size)
                        selection.cell(
                            frame,
                            area,
                            cell.value ?? cell.text,
                            cell.color ?? theme.text.secondary,
                            bg,
                            cell.bold,
                            cell.text,
                            cell.url,
                            !!cell.url && focusable,
                        )
                        if (cell.warning)
                            label(
                                frame,
                                row(area, 0, widthOf(cell.text)),
                                cell.warning,
                                theme.status.warning,
                                bg,
                            )
                    }
                    button(
                        frame,
                        row(rect, 0, actions),
                        'export-' + item.id,
                        'Export',
                        () => state.start('export', entry),
                        'tinted',
                        { disabled, focusable },
                    )
                    button(
                        frame,
                        row(rect, 0, actions + 9),
                        'remove-' + item.id,
                        'Remove',
                        () => state.start('remove', entry),
                        'danger',
                        { disabled, focusable },
                    )
                },
            })
            used = top + bodyRect.rows
            if (!grouped) {
                if (bottom === 3) rule(frame, row(content, used))
                used += bottom
                add(row(content, used - 1))
            }
        }
        const statusY = Math.min(used + 1, room)
        const status = row(content, statusY)
        if (busy) label(frame, status, busy, theme.text.tertiary)
        else if (message?.exported) {
            const { file, passwordFile, issuerId } = message.exported
            function pathLine(rect: Rect, prefix: string, path: string, password = false) {
                label(frame, rect, prefix, password ? theme.text.tertiary : theme.status.success)
                const rest = row(rect, 0, prefix.length)
                selection.cell(
                    frame,
                    rest,
                    path,
                    theme.text.primary,
                    theme.bg.page,
                    false,
                    password ? basename(path) : pathLabel(path, rest.columns),
                    canReveal() ? { reveal: () => reveal(path) } : undefined,
                    canReveal(),
                )
            }
            pathLine(status, `${symbols.success} Exported to `, file)
            if (footer === 2) {
                const extraLine = row(content, statusY + 1)
                if (passwordFile) pathLine(extraLine, ' with its password in ', passwordFile, true)
                else if (issuerId) {
                    const full = ' Its issuer id, which import asks: ' + issuerId
                    const text = widthOf(full) <= extraLine.columns ? full : 'Issuer ID ' + issuerId
                    selection.cell(frame, extraLine, text, theme.text.tertiary)
                }
            }
        } else if (message?.place) {
            const link = message.place.label
            const x =
                footer === 2
                    ? 0
                    : Math.min(widthOf(message.text) + 1, status.columns - widthOf(link) - 1)
            label(
                frame,
                row(status, 0, 0, x ? x - 1 : status.columns),
                message.text,
                theme.status.danger,
            )
            const line = row(content, statusY + footer - 1, x)
            button(frame, line, 'required-key', link, state.openPlace, 'link')
            label(frame, row(line, 0, widthOf(link)), '.', theme.status.danger)
        } else if (message || note) {
            selection.cell(
                frame,
                status,
                message?.text ?? note!,
                message?.error
                    ? theme.status.danger
                    : note
                      ? theme.text.tertiary
                      : message?.hint
                        ? theme.status.warning
                        : theme.status.success,
            )
            if (message?.hint && footer === 2)
                selection.cell(frame, row(content, statusY + 1), message.hint)
        }
    }
    return { draw, questions: state.questions, leave: state.leave, close: state.close }
}
