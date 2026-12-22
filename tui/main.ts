import { existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runApp } from 'tui'
import { rememberProject } from '../lib/projects.js'
import { copyToClipboard } from './lib/clipboard.js'
import { createView } from './app.ts'
import { createUpdate } from './components/UpdateBanner.ts'
import { demoProject, openProject } from './state/project.ts'
import { terminalColors } from './theme.ts'

const arg = process.argv[2]
const demo = arg === '--demo'
const dir = resolve(process.env.INIT_CWD ?? process.cwd(), arg ?? '.')
if (!demo && !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    console.error('Folder not found: ' + dir)
    process.exit(1)
}
if (!process.stdin.isTTY || !process.stderr.isTTY) {
    console.error('The Uno TUI needs an interactive terminal.')
    process.exit(1)
}

let timer: NodeJS.Timeout | undefined
let spinner: NodeJS.Timeout | undefined
let closing: Promise<void> | undefined
let project = demo ? demoProject(redraw) : openProject(dir, redraw)
const update = demo
    ? undefined
    : createUpdate(redraw, () => project.commands.some((c) => c.running), {
          onInstalled() {
              if (!process.connected || closing) return
              process.send?.({ restart: project.dir ?? dir })
              quit()
          },
      })
if (!demo && !project.welcome) rememberProject(dir, { opened: true })
let view = createView(project, quit, copyToClipboard, open, update)

// The welcome screen can only enter a project after its create command closes.
// Keep the terminal, update check and command history across that transition.
function open(path: string) {
    if (!existsSync(join(path, 'uno.config.json')) || closing) return
    view.close()
    void project.close()
    rememberProject(path, { opened: true })
    project = openProject(path, redraw)
    view = createView(project, quit, copyToClipboard, open, update)
    app.redraw()
}

function redraw() {
    if (closing) return
    view.invalidate()
    timer ??= setTimeout(() => {
        timer = undefined
        const task = project.creation
        if (project.welcome && task?.status === 'exited') open(resolve(dir, task.detail))
        if (project.commands.some((c) => c.running)) {
            spinner ??= setInterval(() => app.redraw(), 80)
        } else {
            clearInterval(spinner)
            spinner = undefined
        }
        app.redraw()
    }, 50)
}
function close() {
    if (!closing) {
        view.close()
        clearTimeout(timer)
        clearInterval(spinner)
        closing = Promise.resolve().then(async () => {
            await Promise.all([update?.close(), project.close()])
        })
    }
    return closing
}
function quit() {
    void close().then(() => app.stop())
    app.redraw()
}
process.on('exit', () => project.kill())
const app = runApp({
    ...view.options,
    colors: terminalColors(
        process.env,
        process.platform === 'win32' ? process.stderr.getColorDepth() : undefined,
    ),
    view: (frame) => view.options.view(frame),
    keys: (key, frame) => view.options.keys!(key, frame),
    output: process.stderr,
    onSignal: close,
})
void update?.check()
try {
    process.exitCode = await app.done()
} finally {
    await close()
}
