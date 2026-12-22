import { symbols } from '../lib/symbols.js'
import { paint, widthOf, type Rect, type Frame } from 'tui'
import { checkForUpdate, installUpdate } from '../lib/update.js'
import { palette, theme } from '../lib/theme.js'
import { style } from '../theme.ts'
import { button } from './Button.ts'
import { label, row } from './Layout.ts'

export function createUpdate(
    redraw: () => void,
    busy: () => boolean,
    {
        install = installUpdate,
        onInstalled,
    }: { install?: typeof installUpdate; onInstalled?: () => void } = {},
) {
    const controller = new AbortController()
    let update: { current: string; latest: string } | null = null
    let pending: Promise<void> | undefined
    let status: 'available' | 'installing' | 'failed' | 'manual' | 'installed' = 'available'
    let installed: string | null = null
    function show(found: typeof update) {
        if (controller.signal.aborted) return
        update = found
        if (found) redraw()
    }
    function start() {
        if (!update || pending || busy()) return
        status = 'installing'
        pending = install(update.latest)
            .then(
                (version) => {
                    installed = version
                    status = version ? 'installed' : 'manual'
                    if (version && !controller.signal.aborted) onInstalled?.()
                },
                () => {
                    status = 'failed'
                },
            )
            .finally(() => {
                pending = undefined
                redraw()
            })
    }
    function draw(frame: Frame, rect: Rect) {
        if (!update) return
        const { current, latest } = update
        paint(frame, rect, style(palette.black, theme.highlight))
        const full = 'Uno CLI ' + latest + ' is available (current ' + current + ')'
        const caption = status === 'failed' ? 'Retry' : 'Update'
        const canInstall = status === 'available' || status === 'failed'
        const message = {
            available:
                widthOf(full) <= rect.columns - 17 ? full : 'Uno CLI ' + current + ' → ' + latest,
            installing: 'Updating Uno CLI to ' + latest + symbols.pending,
            installed: 'Uno CLI updated to ' + installed + '. Reopen uno to finish.',
            failed: 'Update failed.',
            manual: 'Update manually to ' + latest + ". This isn't npm's global install.",
        }[status]
        const room = rect.columns - (canInstall ? 17 : pending ? 3 : 7)
        label(frame, row(rect, 1, 2, room), message, palette.black, theme.highlight)
        if (canInstall)
            button(
                frame,
                row(rect, 1, rect.columns - caption.length - 8),
                'update',
                caption,
                start,
                'inverse',
                { disabled: busy() },
            )
        if (!pending)
            button(
                frame,
                row(rect, 1, rect.columns - 3),
                'dismiss',
                symbols.close,
                () => {
                    update = null
                },
                'dismiss',
            )
    }
    return {
        check() {
            return checkForUpdate(controller.signal).then(show)
        },
        show,
        draw,
        get visible() {
            return !!update
        },
        get installing() {
            return !!pending
        },
        async close() {
            controller.abort()
            await pending
        },
    }
}
export type Update = ReturnType<typeof createUpdate>
