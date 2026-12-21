import {
    definePrimitive,
    paint,
    split,
    widthOf,
    type AppOptions,
    type Frame,
    type Key,
    type Rect,
} from 'tui'
import { theme } from '../tui/theme.js'
import { shellQuote } from '../tui/events.js'
import { button, inputMode } from './components/Button.ts'
import { dialog } from './components/Dialog.ts'
import { header } from './components/Header.ts'
import { centered, label, row } from './components/Layout.ts'
import { createLog } from './components/LogView.ts'
import { createSelection } from './components/Selectable.ts'
import { createSession } from './components/Session.ts'
import { tabs } from './components/Tabs.ts'
import type { Update } from './components/UpdateBanner.ts'
import { account } from './screens/Account.ts'
import { createBuilds } from './screens/Build.ts'
import { createSubmit } from './screens/Submit.ts'
import { createRun } from './screens/Run.ts'
import { createWelcome } from './screens/Welcome.ts'
import { Navigation, projectTabs } from './state/navigation.ts'
import type { Project } from './state/project.ts'
import { colors, style } from './theme.ts'

export function createView(
    project: Project,
    quit: () => void,
    clipboard: (text: string) => void,
    open: (path: string) => void = () => {},
    update?: Update,
) {
    const nav = new Navigation()
    let copied = ''
    let expires = 0
    let now = 0
    let guide: string | undefined
    let closing = false
    let tooSmall = false
    function copy(value: string) {
        clipboard(value)
        const count = value.split('\n').length
        copied = count === 1 ? '✔ Copied' : '✔ Copied ' + count + ' lines'
        expires = now + 2000
    }
    const selection = createSelection(copy)
    const log = createLog(copy)
    const session = createSession(copy)
    const run = createRun(project, log, nav, selection)
    const welcome = project.welcome ? createWelcome(project, log, selection, open) : null
    const builds = createBuilds(project, nav, selection, run.install)
    const submit = createSubmit(project, nav, selection, builds, session.show)
    const modal = () => Boolean(guide || welcome?.modal || run.modal || builds.dialog.active)
    const activeLog = () => (session.open ? session.log : log)

    function keys(key: Key) {
        if (key.name === 'mouse') return key.mouse?.action === 'move'
        if (key.ctrl || key.alt || key.name === 'paste' || closing) return false
        if (key.text === 'q') {
            quit()
            return true
        }
        if (update?.installing || tooSmall) return false
        const current = activeLog()
        if (key.text === 'l') {
            session.toggle(project.commands)
        } else if (key.text === 'c' && (current.selecting || selection.selecting)) {
            if (selection.selecting) selection.copySelection()
            else current.copySelection()
        } else if (key.name === 'escape') {
            if (current.selecting || selection.selecting) {
                current.clear()
                selection.clear()
            } else if (session.open) session.toggle(project.commands)
            else if (nav.account) nav.account = undefined
            else return false
        } else if (!session.open && !nav.account && !welcome && nav.tab === 'run') {
            if (key.text === 'r') run.action()
            else if (key.text === 'd' && project.execute) void run.scan()
            else return false
        } else return false
        return true
    }

    // Observe keyboard vs pointer use before a focused control consumes the event.
    // The session and dialogs have their own focus traps above this layer.
    const Screen = definePrimitive({
        name: 'screen',
        state: () => ({}),
        api: () => ({}),
        slots: (slot, Root) => ({
            Root,
            Body: slot('body', {
                trap: {
                    modal: false,
                    restoreFocus: false,
                    contains: () => false,
                    outsidePress(key, { frame }) {
                        inputMode(frame, false)
                        if (key.mouse) {
                            selection.outside(key.mouse)
                            log.outside(key.mouse)
                        }
                        copied = ''
                        return false
                    },
                },
                keysFirst(key, { frame }) {
                    if (key.name !== 'reply') inputMode(frame, true)
                    return false
                },
            }),
        }),
    })

    function drawScreen(frame: Frame, screen: Rect) {
        const running = project.commands.filter((c) => c.running).length
        const note = closing ? (running ? 'Stopping…' : 'Closing…') : undefined
        const body = header(
            frame,
            screen,
            project,
            selection,
            !!nav.account,
            () => {
                if (nav.account) nav.account = undefined
                else nav.openAccount()
            },
            note,
        )
        if (nav.account || nav.tab !== 'submit') submit.leave()
        if (nav.account) {
            account(frame, body, nav, project, selection, () => {
                guide = 'Build Credentials'
            })
        } else if (welcome) welcome.draw(frame, body)
        else {
            const panel = tabs(frame, body, 'project-tabs', projectTabs, nav.tab, (tab) => {
                nav.tab = tab
                if (tab !== 'run') builds.refresh()
            })
            if (nav.tab === 'run') run.draw(frame, panel)
            else if (nav.tab === 'build') builds.build(frame, panel)
            else submit.draw(frame, panel)
        }
    }

    function drawModal(frame: Frame) {
        if (!guide) {
            welcome?.create(frame)
            run.choose(frame)
            builds.dialog.draw(frame)
            return
        }
        const command = 'npm run tui' + (project.dir ? ' -- ' + shellQuote(project.dir) : '')
        const close = () => {
            guide = undefined
        }
        dialog(
            frame,
            { id: 'ink', title: guide, note: 'Ink', height: 4, hint: 'Esc close', cancel: close },
            (area) => {
                label(
                    frame,
                    row(area),
                    'Open the Ink interface to continue.',
                    theme.text.primary,
                    theme.bg.raised,
                    true,
                )
                label(frame, row(area, 1), command, theme.text.secondary, theme.bg.raised)
                button(frame, row(area, 3), 'copy-command', 'Copy command', () => {
                    copy(command)
                    close()
                })
                button(frame, row(area, 3, 16), 'cancel', 'Close', close, 'secondary')
            },
        )
    }

    const options: AppOptions = {
        theme: colors,
        mouse: true,
        keys,
        view(frame) {
            now = frame.time
            paint(frame, frame.rect, style(theme.text.primary))
            const banner = update?.visible ? 3 : 0
            tooSmall = frame.rect.columns < 60 || frame.rect.rows < 13 + banner
            if (tooSmall) {
                label(
                    frame,
                    frame.rect,
                    'Resize to 60 × ' + (13 + banner) + ' or larger · q quit',
                    theme.text.tertiary,
                )
                return
            }
            const page = { x: 1, y: 1, columns: frame.rect.columns - 2, rows: frame.rect.rows - 1 }
            const [top, screen] = split(page, 'rows', [banner, -1, 3])
            const key = [
                nav.tab,
                nav.store,
                nav.account,
                nav.platform,
                nav.section,
                session.open,
                modal(),
                frame.rect.columns,
                frame.rect.rows,
            ].join('/')
            selection.begin(key)
            if (session.open || modal() || nav.account || nav.tab !== 'run') log.clear()
            Screen.Root(frame, { id: 'screen', disabled: closing || update?.installing }, (root) =>
                Screen.Body(root, page, () => {
                    if (banner) update!.draw(frame, top)
                    drawScreen(frame, screen)
                }),
            )
            const above = session.draw(frame, page, screen, project.commands, keys)
            if (!modal()) {
                const selecting = activeLog().selecting || selection.selecting
                const message = selecting
                    ? 'Click the selection or press C to copy'
                    : now < expires
                      ? copied
                      : ''
                if (message && above > page.y) {
                    const rect = centered(page, above - page.y - 1, message)
                    label(
                        frame,
                        row(rect, 0, 0, widthOf(message)),
                        message,
                        selecting ? theme.text.secondary : theme.status.success,
                    )
                }
                if (message && !selecting) frame.animate()
            }
            drawModal(frame)
        },
    }
    return {
        options,
        invalidate() {
            log.invalidate()
            session.log.invalidate()
        },
        close() {
            closing = true
            run.cancel()
            builds.dialog.close()
            submit.close()
        },
    }
}
