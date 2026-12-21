import { center, inset, widthOf, type Frame, type Rect } from 'tui'
import { certificateUrl, profileUrl } from '../../lib/apple.js'
import { openBrowser } from '../../lib/browser.js'
import {
    CERTIFICATE_KINDS,
    DISTRIBUTION_LABELS,
    TEAM_KEYS_PAGE,
    keysPage,
} from '../../tui/credentials.js'
import { dateText } from '../../tui/events.js'
import { SECTIONS } from '../../tui/places.js'
import { canReveal, reveal } from '../../tui/reveal.js'
import { theme } from '../../tui/theme.js'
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

const icon = new URL('../../tui/assets/cloud.png', import.meta.url)
const columns: Record<Section, [string, number][]> = {
    profiles: [
        ['Profile', 15],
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
        ['Service account', 32],
        ['Key id', 12],
        ['Added', 10],
    ],
}

interface Cell {
    text: string
    value?: string
    color?: string
    url?: string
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
        text: id + (missing ? ' · No .p12' : ''),
        value: id,
        url: type === 'certificate' ? certificateUrl(id) : profileUrl(id),
    }
}

function cells(section: Section, item: Credential): Cell[] {
    const date = (value?: string) => ({ text: value ? dateText(value, { time: false }) : '–' })
    switch (section) {
        case 'profiles': {
            const distribution = item.distribution ?? ''
            const labels: Record<string, string> = DISTRIBUTION_LABELS
            return [
                { text: labels[distribution] ?? distribution },
                date(item.expires),
                {
                    text: ['app-development', 'ad-hoc'].includes(distribution)
                        ? String(item.devices?.length ?? 0)
                        : '–',
                },
                { text: item.team ?? '–' },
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
                date(item.expires),
                appleId('certificate', item.appleId, item.status),
                { text: item.sha1 ?? '–' },
            ]
        }
        case 'apiKeys':
            return [
                { text: item.keyId ?? '–', url: TEAM_KEYS_PAGE },
                { text: item.team ?? '–' },
                { text: item.issuerId ?? '–' },
                date(item.created),
            ]
        case 'serviceAccountKeys':
            return [
                { text: item.email ?? '–', color: theme.highlight },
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

// Let fingerprints and account names take the available space. Keep the two
// Apple status columns visible before dropping other details in narrow windows.
function layout(section: Section, width: number) {
    const fields = columns[section].map(([title, size], index) => ({ title, size, index }))
    if (section === 'profiles') {
        if (width < 86) fields[5].size = 14
        if (width < 77) fields.splice(2, 1)
        if (width < 68) fields.splice(2, 1)
        if (width < 56) fields.splice(1, 1)
    } else {
        const flexible =
            section === 'serviceAccountKeys' ? 0 : section === 'apiKeys' ? 2 : fields.length - 1
        const fixed = fields.reduce((sum, field, i) => sum + (i === flexible ? 0 : field.size), 0)
        fields[flexible].size = Math.max(6, width - fixed - 2 * (fields.length - 1))
    }
    let x = 0
    return fields.map((field) => {
        const column = { ...field, x }
        x += field.size + 2
        return column
    })
}

function instructions(frame: Frame, area: Rect, section: Section) {
    const lines: [string, string?][] =
        section === 'apiKeys'
            ? [
                  [
                      'No keys yet. Open App Store Connect → Users and Access.',
                      'https://appstoreconnect.apple.com',
                  ],
                  ['Choose Integrations → App Store Connect API → Team Keys.', TEAM_KEYS_PAGE],
                  ['Generate an Admin key and download its .p8 file.'],
                  ['Keep a copy. Apple lets you download it only once.'],
              ]
            : section === 'serviceAccountKeys'
              ? [
                    [
                        'Open Google Cloud → IAM & Admin → Service Accounts.',
                        'https://console.cloud.google.com',
                    ],
                    ['Create an account and copy its email.'],
                    ['Under Manage keys, create and download a JSON key.'],
                    ['Enable the Google Play Android Developer API.'],
                    [
                        'Open Play Console → Users and permissions.',
                        'https://play.google.com/console',
                    ],
                    ['Invite the email for Releases, Draft apps and Store presence.'],
                ]
              : [
                    [
                        section === 'certificates'
                            ? 'No certificates yet. Xcode can still sign device builds.'
                            : 'No projects yet.',
                    ],
                ]
    for (const [i, [text, url]] of lines.entries()) {
        if (i >= area.rows) break
        if (url)
            button(frame, row(area, i), 'instructions-' + i, text, () => openBrowser(url), 'link')
        else label(frame, row(area, i), text, theme.text.tertiary)
    }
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
        const fields = layout(section, content.columns - 2)
        const extra =
            message?.hint || message?.exported?.passwordFile || message?.exported?.issuerId
        const footer = busy || message || note ? (!busy && extra && content.rows >= 5 ? 2 : 1) : 0
        const room = content.rows - footer - (grouped ? 0 : 1)
        const top = room >= 5 ? 2 : 0
        if (top) {
            for (const { title, x, size } of fields)
                selection.cell(
                    frame,
                    row(content, 0, x + 1, size),
                    title.toUpperCase(),
                    theme.text.tertiary,
                )
            rule(frame, row(content, 1))
        }
        const height = room - top
        const bodyRect = { ...content, y: content.y + top, rows: height }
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
                row(rect, 0, create ? 12 : 0),
                'import-' + suffix,
                '+ Import',
                () => state.start('import', entry),
                'tinted',
                { disabled, focusable },
            )
        }

        if (!rows.length) instructions(frame, bodyRect, section)
        else {
            selected = Math.min(selected, rows.length - 1)
            const lines = height >= 2 ? 2 : 1
            list(frame, bodyRect, {
                id: 'credential-list-' + section,
                index: selected,
                count: rows.length,
                height: lines,
                loop: false,
                choose(i) {
                    selected = i
                    selection.clear()
                },
                onScroll: selection.clear,
                draw(rect, i, bg) {
                    const entry = rows[i]
                    const { owner, item, team } = entry
                    const focused = i === selected
                    const name = owner?.name ?? team ?? ''
                    const actions = row(rect, rect.rows - 1, 1)
                    const end = actions.columns - 19
                    if (item) {
                        const values = cells(section, item)
                        const line = row(rect, 0, 1, rect.rows === 1 ? end - 1 : rect.columns - 2)
                        for (const { index, x, size } of fields) {
                            const cell = values[index]
                            const url = cell.url
                            selection.cell(
                                frame,
                                row(line, 0, x, size),
                                cell.value ?? cell.text,
                                url ? theme.brand.text : (cell.color ?? theme.text.primary),
                                bg,
                                false,
                                cell.text,
                                url ? () => openBrowser(url) : undefined,
                                !!url && focused,
                            )
                        }
                        button(
                            frame,
                            row(actions, 0, end),
                            'export-' + item.id,
                            'Export',
                            () => state.start('export', entry),
                            'tinted',
                            { disabled, focusable: focused },
                        )
                        button(
                            frame,
                            row(actions, 0, end + 9),
                            'remove-' + item.id,
                            'Remove',
                            () => state.start('remove', entry),
                            'danger',
                            { disabled, focusable: focused },
                        )
                    } else if (owner?.id) add(actions, entry, focused)
                    else
                        label(
                            frame,
                            actions,
                            'No id in uno.config.json for this project.',
                            theme.status.warning,
                            bg,
                        )
                    if (name && rect.rows > 1) {
                        const info = row(rect, item ? 1 : 0, 1, item ? end - 1 : rect.columns - 2)
                        selection.cell(frame, info, name, theme.highlight, bg, true)
                        const path = owner?.path
                        const rest = row(info, 0, widthOf(name) + 2)
                        if (path && rest.columns > 0)
                            selection.cell(
                                frame,
                                rest,
                                path,
                                theme.text.secondary,
                                bg,
                                false,
                                pathLabel(path, rest.columns),
                            )
                    }
                },
            })
        }
        if (!grouped) add(row(content, room))
        const status = row(content, content.rows - footer)
        if (busy) label(frame, status, busy, theme.highlight)
        else if (message?.exported) {
            const { file, passwordFile, issuerId } = message.exported
            function pathLine(rect: Rect, prefix: string, path: string) {
                label(frame, rect, prefix, theme.status.success)
                const rest = row(rect, 0, prefix.length)
                selection.cell(
                    frame,
                    rest,
                    path,
                    theme.brand.text,
                    theme.bg.page,
                    false,
                    pathLabel(path, rest.columns),
                    canReveal() ? () => reveal(path) : undefined,
                    canReveal(),
                )
            }
            pathLine(status, 'Exported to ', file)
            if (footer === 2) {
                const extraLine = row(content, content.rows - 1)
                if (passwordFile) pathLine(extraLine, 'Password file ', passwordFile)
                else if (issuerId) selection.cell(frame, extraLine, 'Issuer ID ' + issuerId)
            }
        } else if (message?.place) {
            const link = message.place.label
            const x = Math.min(widthOf(message.text) + 1, status.columns - widthOf(link))
            label(frame, row(status, 0, 0, x - 1), message.text, theme.status.warning)
            button(frame, row(status, 0, x), 'required-key', link, state.openPlace, 'link')
        } else if (message || note) {
            selection.cell(
                frame,
                status,
                message?.text ?? note!,
                message?.error
                    ? theme.status.danger
                    : note || message?.hint
                      ? theme.status.warning
                      : theme.status.success,
            )
            if (message?.hint && footer === 2)
                selection.cell(frame, row(content, content.rows - 1), message.hint)
        }
    }
    return { draw, questions: state.questions, leave: state.leave, close: state.close }
}
