import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runApp } from 'tui'
import { copyToClipboard } from '../tui/clipboard.js'
import { createView } from './app.ts'
import { demoProject, openProject } from './project.ts'

const arg = process.argv[2]
const dir = arg && arg !== '--demo' ? resolve(process.env.INIT_CWD ?? process.cwd(), arg) : null
if (dir && !existsSync(join(dir, 'uno.config.json'))) {
    console.error('No uno.config.json in ' + dir)
    process.exit(1)
}
if (!process.stdin.isTTY || !process.stderr.isTTY) {
    console.error('The Uno prototype needs an interactive terminal.')
    process.exit(1)
}

// Coalesce external updates like Ink's useChanges. Input still redraws immediately.
let timer: NodeJS.Timeout | undefined
let closing: Promise<void> | undefined
function redraw() {
    if (closing) return
    view.invalidate()
    timer ??= setTimeout(() => {
        timer = undefined
        app.redraw()
    }, 50)
}
const project = dir ? openProject(dir, redraw) : demoProject(redraw)
function close() {
    clearTimeout(timer)
    closing ??= project.close()
    return closing
}

process.on('exit', project.kill)
const view = createView(project, () => app.stop(), copyToClipboard)
const app = runApp({ ...view.options, output: process.stderr, onSignal: close })
try {
    process.exitCode = await app.done()
} finally {
    await close()
}
