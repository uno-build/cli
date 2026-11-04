import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
    badge,
    badgeIndent,
    bg,
    fg,
    fitGutter,
    mark,
    row,
    section,
    textIndent,
} from '../lib/style.js'

// Tests run without a terminal, so colorize leaves colors out and only the layout is checked.
describe('fg and bg', () => {
    test('turn a color name into its escape code', () => {
        assert.equal(fg('cyan'), '\u001b[36m')
        assert.equal(bg('cyan'), '\u001b[46m')
        assert.equal(bg('lilac'), '\u001b[48;5;135m')
    })

    test('pass escape codes through', () => {
        assert.equal(bg('\u001b[48;5;42m'), '\u001b[48;5;42m')
    })

    test('no color is no code', () => {
        assert.equal(fg(undefined), '')
    })

    test('an unknown name fails and lists the names', () => {
        assert.throws(() => bg('purple'), /Unknown color: purple \(colors: black, red/)
    })
})

describe('row', () => {
    test('is the gutter, the gap and the text at the text column', () => {
        assert.equal(row('Text'), '       Text')
    })

    test('right-aligns a badge with a background, with a space on each side', () => {
        assert.equal(row('Text', { badge: '1/4', label: 'gray' }), ' 1/4   Text')
    })

    test('right-aligns a badge without a background with no spaces, where the backgrounds end', () => {
        assert.equal(row('Text', { badge: '✔' }), '    ✔  Text')
        assert.equal(
            row('Text', { badge: '✔' }).indexOf('✔'),
            row('Text', { badge: '1/4', label: 'gray' }).indexOf('4') + 1,
        )
    })

    test('a badge wider than the gutter pushes the text', () => {
        assert.equal(row('Text', { badge: '10/12', label: 'gray' }), ' 10/12   Text')
    })

    test('with a background, pads the text with a space on each side', () => {
        assert.equal(row('Text', { background: 'cyan' }), '        Text ')
    })

    test('indents further lines of the text to the text column', () => {
        assert.equal(row('One\nTwo', { badge: '✖' }), '    ✖  One\n       Two')
    })

    test('an unknown color fails', () => {
        assert.throws(() => row('Text', { labelColor: 'purple' }), /Unknown color: purple/)
    })
})

describe('mark and badge are rows', () => {
    test('mark puts the symbol in the gutter', () => {
        assert.equal(mark('✔', 'green', 'Done'), row('Done', { badge: '✔' }))
    })

    test('badge puts its text in the gutter', () => {
        assert.equal(badge('tmpl', 'asking', 'Question'), ' tmpl   Question')
    })

    test('badge without text is only its color', () => {
        assert.equal(badge(undefined, 'done', 'Question'), '       Question')
    })

    test('badgeIndent lines up with the text after the badge', () => {
        assert.equal(badgeIndent('1/4'), '       ')
        assert.equal(badgeIndent('template').length, ' template   '.length)
    })
})

describe('badge colors', () => {
    // Colors are only added on a terminal, which tests are not, so this runs in a process that
    // says it is one before loading the styles.
    function colored(code) {
        const script = `process.stdout.isTTY = true; const style = await import(${JSON.stringify(new URL('../lib/style.js', import.meta.url).href)}); ${code}`
        const { NO_COLOR, ...env } = process.env
        return execFileSync(process.execPath, ['--input-type=module', '-e', script], {
            encoding: 'utf8',
            env,
        })
    }

    test('only the badge and a space on each side take the colors, not the padding', () => {
        const line = colored(
            "style.fitGutter(['check']); process.stdout.write(style.badge('id', 'done', 'Question'))",
        )
        assert.equal(line, '   \u001b[42m\u001b[30m id \u001b[0m  Question')
    })

    test('an empty badge colors the whole gutter', () => {
        const line = colored(
            "style.fitGutter(['check']); process.stdout.write(style.section('Spinners', { bold: false }))",
        )
        assert.equal(line, '\n\u001b[48;5;135m       \u001b[0m  Spinners')
    })
})

describe('fitGutter', () => {
    test('widens every row to fit the longest badge', () => {
        try {
            fitGutter(['id', 'engine'])
            assert.equal(badge('id', 'asking', 'Question'), '     id   Question')
            assert.equal(row('Text', { badge: '✔' }), '       ✔  Text')
            assert.equal(textIndent(), '          ')
        } finally {
            fitGutter([])
        }
    })

    test('never makes the gutter narrower than 3 characters', () => {
        try {
            fitGutter(['a'])
            assert.equal(row('Text'), '       Text')
        } finally {
            fitGutter([])
        }
    })
})

describe('UNO_GUTTER', () => {
    // The gutter is read when style.js loads, so each case runs in its own process.
    function textColumn(script, gutter) {
        const { UNO_GUTTER, ...env } = process.env
        return execFileSync(
            process.execPath,
            [
                '--input-type=module',
                '-e',
                `import * as style from './lib/style.js'; ${script}; process.stdout.write(String(style.textIndent().length))`,
            ],
            { encoding: 'utf8', env: gutter === undefined ? env : { ...env, UNO_GUTTER: gutter } },
        )
    }

    test('is the narrowest gutter fitGutter leaves', () => {
        assert.equal(textColumn("style.fitGutter(['hbc'])", '10'), '12')
    })

    test('a wider badge still widens it', () => {
        assert.equal(textColumn("style.fitGutter(['platforms'])", '8'), '13')
    })

    test('is passed on by gutterEnv', () => {
        const script =
            "style.fitGutter(['platform']); process.stdout.write(style.gutterEnv().UNO_GUTTER + ' ')"
        assert.equal(textColumn(script), '10 12')
    })

    test('an invalid value is left out', () => {
        assert.equal(textColumn('', 'wide'), '7')
    })
})

describe('section', () => {
    test('is a blank line, an empty badge in the gutter and the title at the text column', () => {
        assert.equal(section('Spinners'), '\n       Spinners')
    })

    test('with a background, pads the title with a space on each side', () => {
        assert.equal(section('Questions', { background: 'lilac' }), '\n        Questions ')
    })

    test('an unknown color fails', () => {
        assert.throws(() => section('Questions', { label: 'purple' }), /Unknown color: purple/)
    })
})
