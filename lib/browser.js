// Opens a URL in the browser of the system, for uno run web and the links of the TUI.
import { spawn } from 'node:child_process'
import process from 'node:process'

// Without a browser to open, nothing happens: whoever calls it shows the URL anyway.
export function openBrowser(url) {
    const [command, args] =
        process.platform === 'darwin'
            ? ['open', [url]]
            : process.platform === 'win32'
              ? ['cmd', ['/c', 'start', '', url]]
              : ['xdg-open', [url]]
    spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true })
        .on('error', () => {})
        .unref()
}
