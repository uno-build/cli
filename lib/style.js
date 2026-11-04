// The look of the CLI in one place: the palette, the symbols and the small pieces every command
// prints. Colors are left out when stdout is not a terminal or NO_COLOR is set (see colorize).
import { ansi, colorize } from '../commands/bundle/shared.mjs'

export { colorize }

export const colors = {
    ...ansi,
    bold: '\u001b[1m',
    inverse: '\u001b[7m',
}

// Colors by name, for primitives that take them as options. A raw escape code works too.
const FOREGROUNDS = {
    black: 30,
    red: 31,
    green: 32,
    yellow: 33,
    blue: 34,
    magenta: 35,
    cyan: 36,
    white: 97,
    gray: 90,
    lilac: '38;5;135',
}
const BACKGROUNDS = {
    black: 40,
    red: 41,
    green: 42,
    yellow: 43,
    blue: 44,
    magenta: 45,
    cyan: 46,
    white: 47,
    gray: 100,
    lilac: '48;5;135',
}

function colorCode(table, color) {
    if (!color) return ''
    if (color.startsWith('\u001b')) return color
    if (!(color in table))
        throw new Error(`Unknown color: ${color} (colors: ${Object.keys(table).join(', ')})`)
    return `\u001b[${table[color]}m`
}

// The escape code of a text color by name: fg('cyan').
export function fg(color) {
    return colorCode(FOREGROUNDS, color)
}

// The escape code of a background color by name: bg('lilac').
export function bg(color) {
    return colorCode(BACKGROUNDS, color)
}

export const symbols = {
    success: '✔',
    error: '✖',
    // Select options: the one under the cursor, and the rest.
    selected: '●',
    unselected: '○',
    selectHint: '↑↓ enter',
    spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
}

// Every line is laid out in two columns, so everything lines up with the questions:
//
//    1/5   The title of the project     the gutter holds the badge of a question
//          My Game
//      ✔   Copying template             or the symbol of a line
//          $ uno create --name …        text without a symbol starts at the text column
//
// The gutter fits a badge of 3 characters (" 1/5 "), and fitGutter widens it for a command
// whose badges are longer. A badge that still does not fit pushes its line to the right.
// A command that runs another one passes its gutter in UNO_GUTTER (see gutterEnv), and the
// gutter of the other one is never narrower, so the lines of both line up.
const MIN_GUTTER = Math.max(5, Number.parseInt(process.env.UNO_GUTTER, 10) || 0)
const GAP = '  '
let gutter = MIN_GUTTER

// Widens the gutter so all these badges fit, e.g. the labels of a command's questions. Every
// line printed after it lines up with the new width.
export function fitGutter(badges) {
    gutter = Math.max(MIN_GUTTER, ...badges.map((badge) => badge.length + 2))
}

// The environment for a command this one runs, so it prints in the same gutter:
// spawnSync(process.execPath, [script], { env: gutterEnv() }).
export function gutterEnv() {
    return { ...process.env, UNO_GUTTER: String(gutter) }
}

// Where text starts: past the gutter and the gap.
export function textIndent() {
    return ' '.repeat(gutter + GAP.length)
}

// What fills the gutter, aligned to the right. A badge with a background gets a space on each
// side so the background reaches past its text; one without, like the ✔ of a mark, does not, so
// it ends where the backgrounds of the badges end. An empty badge fills the whole gutter.
// Returns [padding, badge]: only the badge part takes the colors.
function gutterParts(badge, background) {
    const text = !badge ? ' '.repeat(gutter) : background ? ` ${badge} ` : badge
    return [' '.repeat(Math.max(0, gutter - text.length)), text]
}

// One line in the two columns: a badge in the gutter, then text. Every other primitive is a row.
//
//   row('A text', { badge: 'tmpl', label: 'gray', labelColor: 'white' })  a question
//   row('Spinners', { label: 'lilac', bold: true })                        a section
//   row('Copying template', { badge: '✔', labelColor: 'green' })           a mark
//
// Options, colors by name (see fg and bg) or as escape codes:
//   badge       Text in the gutter. Default empty, which colors the whole gutter.
//   label       Background of the badge and of a space on each side of it. Default none, and
//               then the badge has no spaces around it.
//   labelColor  Color of the badge text.
//   background  Background of the text, padded with a space on each side. Default none.
//   color       Color of the text.
//   bold        Default false.
// Further lines of the text are indented to the text column.
export function row(text, { badge = '', label, labelColor, background, color, bold = false } = {}) {
    const gutterStyle = `${bg(label)}${fg(labelColor)}`
    const [padding, badgeText] = gutterParts(badge, Boolean(label))
    const textStyle = `${bg(background)}${fg(color)}${bold ? colors.bold : ''}`
    const body = (background ? ` ${text} ` : text).replaceAll('\n', `\n${textIndent()}`)
    return `${padding}${gutterStyle ? colorize(badgeText, gutterStyle) : badgeText}${GAP}${textStyle ? colorize(body, textStyle) : body}`
}

// A symbol in the gutter, then text: mark('✔', 'green', 'Done').
export function mark(symbol, color, text) {
    return row(text, { badge: symbol, labelColor: color })
}

// Text at the text column, every line of it.
export function indented(text) {
    return text
        .split('\n')
        .map((line) => (line ? `${textIndent()}${line}` : line))
        .join('\n')
}

// ✔ text, for a step or a command that finished.
export function success(text) {
    return mark(symbols.success, 'green', text)
}

// ✖ text, for a step or a command that failed.
export function error(text) {
    return mark(symbols.error, 'red', text)
}

// $ uno create …, in grey: a command that was run or can be run.
export function command(text) {
    return indented(colorize(`$ ${text}`, colors.dim))
}

// Starts a group of lines: a blank line, then a row with an empty lilac badge and the title in
// bold. What follows decides its own spacing. Takes the options of row.
//
//   section('Questions', { background: 'lilac' })    the first section of a command
//   section('Spinners')                              the next ones
export function section(title, options) {
    return `\n${row(title, { label: 'lilac', bold: true, ...options })}`
}

// The colors of a question badge in each state: grey while asking, green once answered, red
// when cancelled.
export const badgeStates = {
    asking: { label: 'gray', labelColor: 'white' },
    done: { label: 'green', labelColor: 'black' },
    cancelled: { label: 'red', labelColor: 'white' },
}

// The row of a question: its label as the badge (e.g. "tmpl"), colored for state ('asking',
// 'done' or 'cancelled'), then text. Without a label, the badge is only its color.
export function badge(label = '', state, text) {
    return row(text, { badge: label, ...badgeStates[state] })
}

// Lines under a question line up with its text after the badge.
export function badgeIndent(label = '') {
    const [padding, badgeText] = gutterParts(label, true)
    return ' '.repeat(padding.length + badgeText.length + GAP.length)
}
