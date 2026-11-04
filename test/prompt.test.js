import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { Cancelled, select, text } from '../lib/prompt.js'
import { BACKSPACE, CTRL_C, DOWN, LEFT, UP, fakeStdout, keys, plain, screen } from './helpers.js'

const badge = '2/5'

function ask(prompt, options, ...typed) {
    const output = fakeStdout()
    return {
        output,
        result: prompt({
            message: 'The question',
            badge,
            input: keys(...typed),
            output,
            ...options,
        }),
    }
}

describe('text', () => {
    test('returns what was typed', async () => {
        assert.equal(await ask(text, {}, 'Space Race\r').result, 'Space Race')
    })

    test('Enter on an empty input takes initial', async () => {
        assert.equal(await ask(text, { initial: 'My Game' }, '\r').result, 'My Game')
    })

    test('Tab writes initial into the input to edit it', async () => {
        assert.equal(
            await ask(text, { initial: 'My Game' }, `\t 2${LEFT}${LEFT}${BACKSPACE}\r`).result,
            'My Gam 2',
        )
    })

    test('Tab does nothing once something is typed', async () => {
        assert.equal(await ask(text, { initial: 'My Game' }, 'Other\t\r').result, 'Other')
    })

    test('Tab does nothing without initial', async () => {
        assert.equal(await ask(text, {}, '\tA\r').result, 'A')
    })

    test('typing replaces initial', async () => {
        assert.equal(await ask(text, { initial: 'My Game' }, 'Other\r').result, 'Other')
    })

    test('the arrows and backspace edit the text', async () => {
        assert.equal(await ask(text, {}, `Gme${LEFT}${LEFT}a${LEFT}${BACKSPACE}G\r`).result, 'Game')
    })

    test('an invalid value shows the error and keeps asking', async () => {
        const validate = (value) => (value.includes(' ') ? 'No spaces' : true)
        const { output, result } = ask(text, { validate }, `a b\r${LEFT}${BACKSPACE}\r`)
        assert.equal(await result, 'ab')
        assert.match(output.output, /No spaces/)
    })

    test('initial is validated when Enter takes it', async () => {
        const validate = (value) => (value ? true : 'Required')
        const { output, result } = ask(text, { validate }, '\rx\r')
        assert.equal(await result, 'x')
        assert.match(output.output, /Required/)
    })

    test('Ctrl+C rejects with Cancelled', async () => {
        await assert.rejects(ask(text, {}, `abc${CTRL_C}`).result, Cancelled)
    })

    // Clack redraws only the lines that change and gets wrong a line that appears or disappears,
    // so the error line is always there and the frame never changes height.
    test('Tab after an error does not crash', async () => {
        const validate = (value) => (value === 'ok' ? true : 'Not ok')
        assert.equal(
            await ask(text, { validate }, `bad\r\t\t${BACKSPACE.repeat(3)}ok\r`).result,
            'ok',
        )
    })

    test('the error shows below the input, which stays', async () => {
        const validate = (value) => (value === 'ok' ? true : 'Not ok')
        const output = fakeStdout()
        const input = keys('bad\r')
        const result = text({ message: 'The question', badge, validate, input, output })
        // After an error the same question keeps listening, so the screen is checked while it waits.
        await new Promise((resolve) => setTimeout(resolve, 50))
        assert.equal(screen(output.output), ' 2/5   The question\n       bad█\n       Not ok')
        input.write(CTRL_C)
        await assert.rejects(result, Cancelled)
    })

    test('once the error is fixed, the answer takes the same lines as without it', async () => {
        const validate = (value) => (value === 'ok' ? true : 'Not ok')
        const { output, result } = ask(text, { validate }, `bad\r\t${BACKSPACE.repeat(3)}ok\r`)
        await result
        assert.equal(screen(output.output), ' 2/5   The question\n       ok\n\n')
    })

    test('while asking, shows the badge, the question and initial below', async () => {
        const { output, result } = ask(text, { initial: 'My Game' }, '\r')
        await result
        // The first frame is written whole, before any key.
        assert.ok(plain(output.output).startsWith(' 2/5   The question\n       My Game'))
    })

    test('once answered, leaves the badge, the question, the value below and a blank line', async () => {
        const { output, result } = ask(text, {}, 'Space Race\r')
        await result
        assert.ok(screen(output.output).endsWith(' 2/5   The question\n       Space Race\n\n'))
    })
})

describe('select', () => {
    const options = ['three', 'pixi', 'babylon']

    test('Enter takes the first option by default', async () => {
        assert.equal(await ask(select, { options }, '\r').result, 'three')
    })

    test('starts on initial', async () => {
        assert.equal(await ask(select, { options, initial: 'babylon' }, '\r').result, 'babylon')
    })

    test('moves with the arrows and wraps around', async () => {
        assert.equal(await ask(select, { options }, `${DOWN}\r`).result, 'pixi')
        assert.equal(await ask(select, { options }, `${UP}\r`).result, 'babylon')
    })

    test('moves with j and k', async () => {
        assert.equal(await ask(select, { options }, 'jjk\r').result, 'pixi')
    })

    test('Ctrl+C rejects with Cancelled', async () => {
        await assert.rejects(ask(select, { options }, CTRL_C).result, Cancelled)
    })

    test('while asking, marks the option under the cursor', async () => {
        const { output, result } = ask(select, { options }, '\r')
        await result
        // The first frame is written whole, before any key.
        assert.ok(
            plain(output.output).startsWith(
                ' 2/5   The question ↑↓ enter\n       ● three\n       ○ pixi\n       ○ babylon',
            ),
        )
    })

    test('once answered, leaves only the chosen option below the question', async () => {
        const { output, result } = ask(select, { options }, `${DOWN}\r`)
        await result
        assert.ok(screen(output.output).endsWith(' 2/5   The question\n       pixi\n\n'))
    })
})

describe('select with labels and hints', () => {
    const options = [
        { value: 'three', label: 'Three.js', hint: '(recommended)' },
        { value: 'pixi', label: 'PixiJS' },
        'babylon',
    ]

    test('returns the value, not the label', async () => {
        assert.equal(await ask(select, { options }, '\r').result, 'three')
    })

    test('shows labels, and the hint only next to the option under the cursor', async () => {
        const { output, result } = ask(select, { options }, '\r')
        await result
        // The first frame is written whole, before any key.
        assert.ok(
            plain(output.output).startsWith(
                ' 2/5   The question ↑↓ enter\n       ● Three.js (recommended)\n       ○ PixiJS\n       ○ babylon',
            ),
        )
    })

    test('moving the cursor moves the hint', async () => {
        const { output, result } = ask(select, { options, initial: 'pixi' }, '\r')
        await result
        assert.ok(plain(output.output).includes('● PixiJS\n       ○ babylon'))
        assert.ok(plain(output.output).includes('○ Three.js\n'))
    })

    test('once answered, leaves the label below the question', async () => {
        const { output, result } = ask(select, { options }, '\r')
        await result
        assert.ok(screen(output.output).endsWith(' 2/5   The question\n       Three.js\n\n'))
    })
})
