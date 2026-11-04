// Shows a spinner on stderr while an async task runs, then ✔ or ✖.
//
//   const result = await spinner('Installing dependencies', () => install())
//
// Without a terminal (CI, pipes) it prints plain lines instead of animating, and with
// { silent: true } (e.g. --auto) it prints nothing. Errors from the task are rethrown.
// { done } is the line that replaces the spinner when the task succeeds, instead of ✔ text.
// { stream } writes somewhere other than stderr (tests).
import { error as errorLine, indented, mark, success, symbols } from './style.js'

const FRAMES = symbols.spinner
const INTERVAL = 80

export async function spinner(
    text,
    task,
    { silent = false, done = success(text), stream = process.stderr } = {},
) {
    if (silent) return task()

    if (!stream.isTTY) {
        stream.write(`${indented(`${text}…`)}\n`)
        try {
            const result = await task()
            stream.write(`${done}\n`)
            return result
        } catch (error) {
            stream.write(`${errorLine(text)}\n`)
            throw error
        }
    }

    let frame = 0
    const render = (line) => stream.write(`\r\x1b[2K${line}`)
    render(mark(FRAMES[0], null, `${text}…`))
    const timer = setInterval(() => {
        frame = (frame + 1) % FRAMES.length
        render(mark(FRAMES[frame], null, `${text}…`))
    }, INTERVAL)

    try {
        const result = await task()
        render(`${done}\n`)
        return result
    } catch (error) {
        render(`${errorLine(text)}\n`)
        throw error
    } finally {
        clearInterval(timer)
    }
}
