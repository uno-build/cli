// Shows a spinner on stderr while an async task runs, then ✔ or ✖.
//
//   const result = await spinner('Installing dependencies', () => install())
//
// Without a terminal (CI, pipes) it prints plain lines instead of animating, and with
// { silent: true } (e.g. --auto) it prints nothing. Errors from the task are rethrown.
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const INTERVAL = 80

export async function spinner(text, task, { silent = false } = {}) {
    if (silent) return task()

    const stream = process.stderr
    if (!stream.isTTY) {
        stream.write(`${text}…\n`)
        try {
            const result = await task()
            stream.write(`✔ ${text}\n`)
            return result
        } catch (error) {
            stream.write(`✖ ${text}\n`)
            throw error
        }
    }

    let frame = 0
    const render = (line) => stream.write(`\r\x1b[2K${line}`)
    render(`${FRAMES[0]} ${text}…`)
    const timer = setInterval(() => {
        frame = (frame + 1) % FRAMES.length
        render(`${FRAMES[frame]} ${text}…`)
    }, INTERVAL)

    try {
        const result = await task()
        render(`✔ ${text}\n`)
        return result
    } catch (error) {
        render(`✖ ${text}\n`)
        throw error
    } finally {
        clearInterval(timer)
    }
}
