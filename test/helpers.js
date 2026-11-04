// Shared by the tests: simulated keys for the questions and a stdout that records what is drawn.
// node --test also loads this file as a test file; it has no tests.
import { PassThrough, Writable } from 'node:stream'

// Collects what is printed, so tests stay quiet and can check it. Clack needs a real
// stream to listen to.
export function fakeStdout() {
    const stream = new Writable({
        write(chunk, _encoding, done) {
            stream.output += chunk
            done()
        },
    })
    stream.output = ''
    // Questions are only asked on a terminal.
    stream.isTTY = true
    return stream
}

export const UP = '\u001b[A'
export const DOWN = '\u001b[B'
export const LEFT = '\u001b[D'
export const CTRL_C = '\u0003'
export const BACKSPACE = '\u007f'

// Keys typed into the questions, one string per question. Each string is typed once its question
// listens for keys (Clack drops keys typed before), and Ctrl+C once they run out.
export function keys(...answers) {
    const input = new PassThrough()
    // Questions are only asked on a terminal; Clack switches it to raw mode.
    input.isTTY = true
    input.setRawMode = () => {}
    let scheduled = false
    input.on('newListener', (event) => {
        // A question adds more than one keypress listener at once; type its answer only once.
        if (event !== 'keypress' || scheduled) return
        scheduled = true
        setImmediate(() => {
            scheduled = false
            input.write(answers.length > 0 ? answers.shift() : CTRL_C)
        })
    })
    return input
}

// What a terminal would show, without the escape codes that move the cursor or color text.
export function plain(text) {
    return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
}

// The text left on a terminal after writing output, following the cursor moves and erases that
// Clack uses to redraw only the lines that change. Colors and cursor visibility are ignored.
export function screen(output) {
    const lines = ['']
    let row = 0
    let col = 0
    for (const [token, params, command] of output.matchAll(
        /\u001b\[([0-9;?]*)([A-Za-z])|\r|\n|[^\u001b\r\n]/gu,
    )) {
        if (command) {
            const n = Number.parseInt(params, 10)
            if (command === 'A') row = Math.max(0, row - (n || 1))
            if (command === 'B') row += n || 1
            if (command === 'C') col += n || 1
            if (command === 'D') col = Math.max(0, col - (n || 1))
            if (command === 'G') col = Math.max(0, (n || 1) - 1)
            // Erase in line: 0 (default) from the cursor, 2 the whole line.
            if (command === 'K') lines[row] = params === '2' ? '' : (lines[row] ?? '').slice(0, col)
            // Erase in display, from the cursor down.
            if (command === 'J') {
                lines[row] = (lines[row] ?? '').slice(0, col)
                lines.length = row + 1
            }
        } else if (token === '\r') {
            col = 0
        } else if (token === '\n') {
            row++
            col = 0
        } else {
            const line = (lines[row] ?? '').padEnd(col)
            lines[row] = line.slice(0, col) + token + line.slice(col + 1)
            col++
        }
        while (lines.length <= row) lines.push('')
    }
    return lines.join('\n')
}
