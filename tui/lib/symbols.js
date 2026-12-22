// The shell can run in different terminal hosts. These hints cannot identify the font.
export function useAscii(platform, env) {
    if (env.UNO_ASCII === '1') return true
    if (env.UNO_ASCII === '0' || platform !== 'win32') return false
    return !(env.WT_SESSION || env.TERM_PROGRAM === 'vscode' || env.TERM?.startsWith('xterm'))
}

const ascii = useAscii(process.platform, process.env)
export const symbols = {
    menu: ascii ? ':::' : '≡',
    close: 'x',
    times: ascii ? 'x' : '×',
    success: ascii ? '+' : '✔',
    failure: ascii ? 'x' : '✖',
    pending: ascii ? '...' : '…',
    dot: '•',
    frames: ascii ? '|/-\\' : '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏',
}
