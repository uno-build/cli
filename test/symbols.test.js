import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useAscii, symbols } from '../tui/lib/symbols.js'

test('Windows uses simple symbols unless a known terminal is detected', () => {
    assert.equal(useAscii('win32', {}), true)
    for (const env of [{ WT_SESSION: 'id' }, { TERM_PROGRAM: 'vscode' }, { TERM: 'xterm-256color' }])
        assert.equal(useAscii('win32', env), false)
    for (const platform of ['darwin', 'linux']) assert.equal(useAscii(platform, {}), false)
})

test('UNO_ASCII overrides terminal detection', () => {
    assert.equal(useAscii('win32', { UNO_ASCII: '0' }), false)
    assert.equal(useAscii('win32', { WT_SESSION: 'id', UNO_ASCII: '1' }), true)
    assert.equal(useAscii('linux', { UNO_ASCII: '1' }), true)
    if (useAscii(process.platform, process.env)) {
        assert.equal(symbols.menu, ':::')
        for (const value of Object.values(symbols)) assert.match(value, /^[ -~]+$/)
    } else {
        assert.equal(symbols.menu, '≡')
        assert.equal(symbols.failure, '✖')
    }
})
