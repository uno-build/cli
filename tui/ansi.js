// The colour codes (SGR, ESC [ … m) in the output of a command, as pieces of text with colours
// of the design system instead of those of the terminal: uno prints the basic ANSI ones (see
// lib/style.js), red for errors, green for what is done, cyan, grey, and lilac badges, which
// would come out in whatever palette the terminal has. Colours given exactly, in 256 colours or
// as RGB, are kept as they are.
import { palette, theme } from "./theme.js"

const FOREGROUNDS = {
    30: palette.ink[950],
    31: theme.status.danger,
    32: theme.status.success,
    33: theme.status.warning,
    34: palette.brand[400],
    35: palette.brand[300],
    36: theme.status.info,
    37: theme.text.primary,
    90: theme.text.tertiary,
    91: theme.status.danger,
    92: theme.status.success,
    93: theme.status.warning,
    94: palette.brand[400],
    95: palette.brand[300],
    96: theme.status.info,
    97: theme.text.primary,
}

// Backgrounds are those of badges, with a dark or light label on them.
const BACKGROUNDS = {
    40: palette.ink[950],
    41: theme.status.danger,
    42: theme.status.success,
    43: theme.status.warning,
    44: theme.brand.solid,
    45: theme.brand.solid,
    46: theme.status.info,
    47: theme.text.primary,
    100: theme.border.strong,
    101: theme.status.danger,
    102: theme.status.success,
    103: theme.status.warning,
    104: theme.brand.solid,
    105: theme.brand.solid,
    106: theme.status.info,
    107: theme.text.primary,
}

// 256 colours that uno uses by name: 135 is the lilac of lib/style.js.
const NAMED_256 = { 135: theme.brand.solid }

// The colour for text on a background that a piece gives without a colour for its text, like the
// lilac title of a section of uno: dark on a light background, light on a dark one.
export function textOn(background) {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(background ?? "")
    if (!match) return theme.text.primary
    const [r, g, b] = match.slice(1).map((value) => {
        const channel = parseInt(value, 16) / 255
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.25 ? palette.ink[950] : theme.text.primary
}

const hex = (r, g, b) => "#" + [r, g, b].map((value) => Number(value).toString(16).padStart(2, "0")).join("")

// The colour of 38;5;n or 38;2;r;g;b (and 48 for the background), from the codes after 38 or 48.
// Returns the colour and how many codes it took.
function extended(codes) {
    if (codes[0] === 5) return [NAMED_256[codes[1]] ?? `ansi256(${codes[1]})`, 2]
    if (codes[0] === 2) return [hex(codes[1], codes[2], codes[3]), 4]
    return [undefined, 0]
}

// Pieces of a line, [{ text, fg, bg, bold, dim }], with the colours a piece has, or undefined
// for those it leaves to the line. The text of the pieces, joined, is the line without codes.
export function parseAnsi(line) {
    const pieces = []
    let style = {}
    let last = 0
    const push = (text) => text && pieces.push({ text, ...style })
    for (const match of line.matchAll(/\x1b\[([0-9;]*)m/g)) {
        push(line.slice(last, match.index))
        last = match.index + match[0].length
        const codes = match[1] === "" ? [0] : match[1].split(";").map(Number)
        for (let i = 0; i < codes.length; i++) {
            const code = codes[i]
            if (code === 0) style = {}
            else if (code === 1) style = { ...style, bold: true }
            else if (code === 2) style = { ...style, dim: true }
            else if (code === 22) style = { ...style, bold: false, dim: false }
            else if (code === 7) style = { ...style, fg: style.bg ?? theme.bg.page, bg: style.fg ?? theme.text.primary }
            else if (code === 39) style = { ...style, fg: undefined }
            else if (code === 49) style = { ...style, bg: undefined }
            else if (code === 38 || code === 48) {
                const [color, taken] = extended(codes.slice(i + 1))
                style = { ...style, [code === 38 ? "fg" : "bg"]: color }
                i += taken
            } else if (FOREGROUNDS[code]) style = { ...style, fg: FOREGROUNDS[code] }
            else if (BACKGROUNDS[code]) style = { ...style, bg: BACKGROUNDS[code] }
        }
    }
    push(line.slice(last))
    return pieces
}
