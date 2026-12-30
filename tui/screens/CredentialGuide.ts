import { ScrollArea, widthOf, wrapTextRows, type Frame, type Rect } from 'tui'
import { theme } from '../lib/theme.js'
import { row } from '../components/Layout.ts'
import type { Selection } from '../components/Selectable.ts'
import type { Section } from '../state/credentials.ts'

// Like Ink's Steps, a menu name is brighter than the rest of the sentence.
type Piece = string | [string]
const apple: Piece[][] = [
    ['Go to App Store Connect: ', 'https://appstoreconnect.apple.com'],
    ['Open ', ['Users and Access'], ' → ', ['Integrations'], ' → ', ['App Store Connect API'], '.'],
    ['Under ', ['Team Keys'], ', generate a key with ', ['Admin'], ' access.'],
    ['Download its .p8. Apple lets you download it only once.'],
]
const google: Piece[][] = [
    [
        'Go to Google Cloud: ',
        'https://console.cloud.google.com',
        ', and choose or create a project.',
    ],
    [
        'Open ',
        ['IAM & Admin'],
        ' → ',
        ['Service Accounts'],
        ' → ',
        ['Create service account'],
        ', name it, and copy its ',
        ['Email'],
        '.',
    ],
    [
        'In its ',
        ['⋮'],
        ' → ',
        ['Manage keys'],
        ' → ',
        ['Add key'],
        ' → ',
        ['Create new key'],
        ' → ',
        ['JSON'],
        '. It downloads its .json.',
    ],
    [
        'Open ',
        ['APIs & Services'],
        ' → ',
        ['Library'],
        ' → ',
        ['Google Play Android Developer API'],
        ' → ',
        ['Enable'],
        '.',
    ],
    ['Go to Google Play Console: ', 'https://play.google.com/console'],
    [
        'Open ',
        ['Users and permissions'],
        ' → ',
        ['Invite new users'],
        ', paste the ',
        ['Email'],
        ', and in ',
        ['App permissions'],
        ' add your app with ',
        ['Releases'],
        ', ',
        ['Draft apps'],
        ' and ',
        ['Store presence'],
        '.',
    ],
]

export function credentialGuide(frame: Frame, area: Rect, section: Section, selection: Selection) {
    const lines: ((rect: Rect) => void)[] = []
    function paragraph(pieces: Piece[], number?: number, color = theme.text.secondary) {
        const indent = number ? 5 : 0
        const plain = pieces.flat().join('')
        for (const { start, end } of wrapTextRows(plain, area.columns - indent)) {
            lines.push((rect) => {
                if (number && !start) selection.cell(frame, rect, '  ' + number + '. ', color)
                let x = indent
                let pos = 0
                for (const piece of pieces) {
                    const value = typeof piece === 'string' ? piece : piece[0]
                    const part = value.slice(Math.max(start - pos, 0), Math.max(end - pos, 0))
                    pos += value.length
                    if (!part) continue
                    const url = value.startsWith('https://') ? value : undefined
                    selection.cell(
                        frame,
                        row(rect, 0, x),
                        part,
                        typeof piece === 'string' ? color : theme.text.primary,
                        theme.bg.page,
                        false,
                        part,
                        url,
                    )
                    x += widthOf(part)
                }
            })
        }
    }

    if (section === 'apiKeys' || section === 'serviceAccountKeys') {
        paragraph(['No keys yet. To create one:'])
        const steps = section === 'apiKeys' ? apple : google
        steps.forEach((pieces, i) => paragraph(pieces, i + 1))
    } else if (section === 'certificates')
        paragraph(
            ['No certificates yet. Import a .p12 or create one with an App Store Connect team key.'],
            undefined,
            theme.text.disabled,
        )
    else paragraph(['No projects yet.'], undefined, theme.text.tertiary)

    // Leave Import reachable even when the instructions need scrolling.
    const rows = Math.min(lines.length, area.rows)
    const draw = (offset: number) => {
        for (let i = 0; i < rows; i++) lines[offset + i](row(area, i))
    }
    if (rows === lines.length) draw(0)
    else if (rows > 0)
        ScrollArea.Root(
            frame,
            {
                id: 'guide-' + section,
                total: lines.length,
                scrollbar: false,
                onOffsetChange: selection.clear,
            },
            (root) => ScrollArea.Viewport(root, area, (part) => draw(part.api.offset())),
        )
    return rows
}
