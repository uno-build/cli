import { basename } from 'node:path'
import { Input, paint, text, widthOf, wrap, wrapTextRows, type Frame, type Rect } from 'tui'
import { tildePath } from '../lib/paths.js'
import { symbols } from '../lib/symbols.js'
import { theme } from '../lib/theme.js'
import { style } from '../theme.ts'
import { button, inputMode } from './Button.ts'
import { choices, dialog, type question } from './Dialog.ts'
import { centered, label, row, rule } from './Layout.ts'

export interface DeveloperIdWizard {
    team?: string
    portal?: string
    page?: number
    csr?: string
    openPortal?: () => void
    showRequest?: () => void
    confirm?: { text: string; run: (file: string) => Promise<void> }
    generate?: () => Promise<void>
    next?: () => void
    back: () => void
    cancel: () => void
}

type Step = Parameters<typeof question>[1]
const bg = theme.bg.raised
const previous = '← Previous'

// Mark Apple labels before wrapping so a name keeps its emphasis across lines.
type Piece = string | [string]

function instruction(frame: Frame, rect: Rect, pieces: Piece[], start = 0, end = Infinity) {
    let x = rect.x
    let pos = 0
    for (const piece of pieces) {
        const bold = Array.isArray(piece)
        const value = bold ? piece[0] : piece
        const part = value.slice(Math.max(0, start - pos), Math.max(0, end - pos))
        pos += value.length
        if (!part) continue
        const color = bold ? theme.text.primary : theme.text.secondary
        x = text(frame, x, rect.y, part, style(color, bg, bold), rect)
    }
}

function appleGuide(frame: Frame, area: Rect, id: string, wizard: DeveloperIdWizard) {
    const findingTeam = !wizard.page
    const heading = findingTeam ? 'Find your Team ID' : 'Choose the certificate type'
    const link = 'Open Apple Developer ↗'
    const role = findingTeam ? '' : ' as the Account Holder'
    const first = wizard.openPortal
        ? `${link} and sign in${role}.`
        : `Sign in${role}.\n${wizard.portal}`
    const instructions: Piece[][] = findingTeam
        ? [['Go to ', ['Membership details'], ' and copy your 10-character ', ['Team ID'], '.']]
        : [
              [
                  'Go to ',
                  ['Certificates'],
                  ' → ',
                  ['+'],
                  '. Under ',
                  ['Software'],
                  ', select ',
                  ['Developer ID Application'],
                  ' and click ',
                  ['Continue'],
                  '.',
              ],
              ['Return here when Apple asks for a signing request.'],
          ]
    const indent = 3
    const steps = [[first], ...instructions]
    const lines = steps.map((pieces) => wrapTextRows(pieces.flat().join(''), area.columns - indent))
    const available = area.rows - (findingTeam ? 2 : 0)
    const free = available - lines.flat().length
    const gap = free > steps.length ? 1 : 0
    let y = 0
    if (free > 0) label(frame, row(area, y++), heading, theme.text.primary, bg, true)
    for (const [index, pieces] of steps.entries()) {
        y += gap
        label(frame, row(area, y), `${index + 1}.`, theme.brand.text, bg, true)
        for (const [i, { start, end }] of lines[index].entries()) {
            const rect = row(area, y++, indent)
            const url = !wizard.openPortal && index === 0 && i > 0
            if (url) label(frame, rect, first.slice(start, end), theme.brand.text, bg)
            else instruction(frame, rect, pieces, start, end)
            if (index === 0 && i === 0 && wizard.openPortal)
                button(frame, rect, id + '-open', link, wizard.openPortal, 'link', { autoFocus: !findingTeam })
        }
    }
    return Math.min(y + 1, available)
}

function requestFile(frame: Frame, area: Rect, id: string, file: string, show: () => void) {
    const link = 'Show in folder'
    const inset = theme.bg.inset
    paint(frame, area, style(theme.text.primary, inset))
    label(frame, row(area, 1, 1), file, theme.text.primary, inset, true)
    const x = area.columns - widthOf(link) - 1
    const target = x >= widthOf(file) + 3 ? row(area, 1, x) : row(area, 2, 1)
    button(frame, target, id + '-show', link, show, 'link', { autoFocus: true })
}

function upload(
    frame: Frame,
    area: Rect,
    id: string,
    wizard: DeveloperIdWizard,
    generate: () => void,
    error?: string,
) {
    const { csr, showRequest } = wizard
    const path = csr && !showRequest ? wrap(tildePath(csr), area.columns) : []
    const gap = area.rows >= Math.max(3, path.length) + 6 ? 1 : 0
    let y = 0
    label(frame, row(area, y++), 'Upload the signing request', theme.text.primary, bg, true)
    y += gap
    if (!csr) {
        const action = 'Generate .certSigningRequest'
        button(frame, row(area, y), id + '-generate', action, generate, 'primary', { autoFocus: true })
        for (const [i, line] of wrap(error ?? '', area.columns).entries())
            label(frame, row(area, y + 2 + i), line, theme.status.danger, bg)
        return
    }
    if (showRequest) {
        requestFile(frame, { ...row(area, y), rows: 3 }, id, basename(csr), showRequest)
        y += 3
    } else {
        for (const part of path) label(frame, row(area, y++), part, theme.text.primary, bg, true)
    }
    y += gap
    function numbered(index: number) {
        label(frame, row(area, y), `${index}.`, theme.brand.text, bg, true)
        return row(area, y++, 3)
    }
    instruction(frame, numbered(1), ['On Apple’s page, upload it with ', ['Choose File'], '.'])
    instruction(frame, numbered(2), ['Click ', ['Continue'], ', then ', ['Download'], ' to get a .cer.'])
    label(frame, numbered(3), 'Keep uno open until you save the certificate.', theme.highlight, bg)
}

function field(
    frame: Frame,
    area: Rect,
    id: string,
    step: Step,
    wizard: DeveloperIdWizard,
    submit: (value: string) => void,
) {
    const importing = wizard.page === 3
    const manual = !importing && !step.items
    const errors = wrap(step.error ?? '', area.columns)
    const rows = Math.max(1, Math.min(step.items?.length ?? 1, area.rows - 2 - errors.length))
    let y = 0
    if (importing) {
        label(frame, row(area, y), 'Import your certificate', theme.text.primary, bg, true)
        y += 2
    } else if (manual) y = appleGuide(frame, area, id, wizard)
    else y = Math.max(0, Math.floor((area.rows - 1 - rows - errors.length) / 2))
    label(frame, row(area, y), step.description + (importing ? '.' : ''), theme.text.secondary, bg)
    if (!manual) y++
    const input = { ...row(area, y, manual ? widthOf(step.description) + 2 : 0), rows }
    if (step.items) choices(frame, input, id + '-list', step, step.items)
    else {
        const browse = 'Browse' + symbols.pending
        if (step.browse) input.columns -= widthOf(browse) + 5
        Input.Root(
            frame,
            {
                id: id + '-input',
                label: step.description,
                autoFocus: true,
                value: step.draft ?? '',
                placeholder: step.placeholder,
                onValueChange: step.onEdit,
                onSubmit: submit,
                style: style(theme.text.primary, theme.bg.inset),
            },
            (root) => Input.Field(root, input),
        )
        if (step.browse)
            button(
                frame,
                row(area, y, input.columns + 1),
                id + '-browse',
                browse,
                step.browse,
                'secondary',
            )
    }
    if (importing && !errors.length) {
        const hint = 'uno will check the certificate and save it for future builds.'
        for (const [i, line] of wrap(hint, area.columns).entries())
            label(frame, row(area, y + 2 + i), line, theme.text.secondary, bg)
    }
    for (const [i, line] of errors.entries())
        label(frame, row(area, y + rows + (manual ? 0 : 1) + i), line, theme.status.danger, bg)
}

export function developerIdWizard(frame: Frame, wizard: DeveloperIdWizard, step: Step) {
    const { page, team } = wizard
    const id = step.id + '-' + ['team', 'apple', 'upload', 'import'][page ?? 0]
    const status = step.busy ?? step.failure
    const value = step.draft ?? step.initial ?? step.items?.[0]?.value ?? ''
    const hasField = !page || page === 3
    const needsRequest = page === 2 && !wizard.csr

    async function generate() {
        if (step.busy) return
        step.error = undefined
        step.busy = 'Generating signing request' + symbols.pending
        frame.redraw()
        try {
            await wizard.generate!()
        } catch (error) {
            step.error = error instanceof Error ? error.message : String(error)
        } finally {
            step.busy = undefined
            frame.redraw()
        }
    }

    function proceed(answer = value) {
        if (!hasField) wizard.next!()
        else if (answer.trim()) step.onAnswer(answer.trim())
        else if (step.browse) step.browse()
        frame.redraw()
    }

    dialog(
        frame,
        {
            id,
            title: 'Developer ID Application',
            height: 11,
            cancel: wizard.cancel,
            keys(key) {
                if (key.name === 'tab') inputMode(frame, true)
                if (page === 3 && !status && step.browse && key.ctrl && key.base === 'o') {
                    step.browse()
                    return true
                }
                return false
            },
        },
        (area, note, footer) => {
            const progress = `${(page ?? 0) + 1} / 4`
            const counter = note.columns - widthOf(progress)
            label(frame, row(note, 0, counter), progress, theme.brand.text, bg, true)
            if (team) {
                const name = 'Team ' + team
                const middle = row(note, 0, 0, counter - 2)
                label(frame, centered(middle, 0, name), name, theme.text.tertiary, bg)
            }

            const content = { ...area, rows: area.rows - 1 }
            rule(frame, row(area, content.rows), false, bg)
            if (status) {
                const color = step.busy ? theme.text.secondary : theme.status.danger
                for (const [i, line] of wrap(status, content.columns).entries())
                    label(frame, row(content, i), line, color, bg)
            } else if (page === 1) appleGuide(frame, content, id, wizard)
            else if (page === 2) upload(frame, content, id, wizard, generate, step.error)
            else field(frame, content, id, step, wizard, proceed)

            button(frame, footer, id + '-cancel', 'Esc Cancel', wizard.cancel, 'link')
            if (status) return
            const action = page === 3 ? 'Save certificate' : 'Next →'
            const nextX = footer.columns - widthOf(action) - 4
            button(
                frame,
                row(footer, 0, nextX - widthOf(previous) - 6),
                id + '-back',
                previous,
                wizard.back,
                'secondary',
                { disabled: !page && !step.answers?.length },
            )
            button(frame, row(footer, 0, nextX), id + '-next', action, proceed, 'primary', {
                disabled: needsRequest || (hasField && !value.trim()),
                autoFocus: !hasField && !needsRequest && !wizard.openPortal,
            })
        },
    )
}
