import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import prompts from 'prompts'
import { CommandError, commandLine, fail, resolveArgs } from '../lib/args.js'

// Covers each argument property; independent from any real command.
const ARGS = {
    title: { description: 'The title', default: 'My Game', required: true },
    appId: {
        description: 'The app id',
        default: (args) => `com.example.${args.title.toLowerCase().replaceAll(' ', '')}`,
        validate: /^[a-z]+(\.[a-z]+)+$/,
    },
    engine: { description: 'The engine', options: ['three', 'pixi'], default: 'three' },
    ui: { description: 'Add UI', options: ['yes', 'no'], default: 'yes' },
    components: { description: 'Components', options: ['react', 'vue'], default: 'react', when: (args) => args.ui === 'yes' },
}

// Collects what resolveArgs prints, so tests stay quiet and can check it.
function fakeStdout() {
    return {
        output: '',
        write(text) {
            this.output += text
        },
    }
}

function resolve(argv, options = {}) {
    return resolveArgs(ARGS, { command: 'test', argv, stdout: fakeStdout(), ...options })
}

// Asserts that the promise rejects with a CommandError whose message matches.
async function rejects(promise, message, code = 1) {
    await assert.rejects(promise, (error) => {
        assert.ok(error instanceof CommandError)
        assert.equal(error.code, code)
        assert.match(error.message, message)
        return true
    })
}

describe('fail', () => {
    test('throws a CommandError with code 1', () => {
        assert.throws(() => fail('boom'), (error) => error instanceof CommandError && error.code === 1 && error.message === 'boom')
    })
})

describe('flags', () => {
    test('camelCase keys are kebab-case flags', async () => {
        const { args } = await resolve(['--auto', '--app-id', 'com.acme.game'])
        assert.equal(args.appId, 'com.acme.game')
    })

    test('unknown flags fail and point to --help', async () => {
        await rejects(resolve(['--colour', 'red']), /Unknown option '--colour'[\s\S]*uno test --help/)
    })

    test('positional arguments fail', async () => {
        await rejects(resolve(['My Game']), /Unexpected argument 'My Game'/)
    })
})

describe('validation', () => {
    test('a value outside options fails and lists them', async () => {
        await rejects(resolve(['--auto', '--engine', 'unity']), /Invalid engine: unity \(options: three, pixi\)/)
    })

    test('a value that does not match validate fails', async () => {
        await rejects(resolve(['--auto', '--app-id', 'My.App']), /Invalid appId: My.App/)
    })

    test('an empty required value fails', async () => {
        await rejects(resolve(['--auto', '--title', '  ']), /title is required/)
    })

    test('a computed default is validated too', async () => {
        await rejects(resolve(['--auto', '--title', '3D Game']), /Invalid appId: com.example.3dgame/)
    })

    test('flags are validated before anything is asked', async () => {
        await rejects(resolve(['--engine', 'unity']), /Invalid engine/)
    })
})

describe('--auto', () => {
    test('missing arguments take their defaults', async () => {
        const { args, auto } = await resolve(['--auto'])
        assert.equal(auto, true)
        assert.deepEqual(args, { title: 'My Game', appId: 'com.example.mygame', engine: 'three', ui: 'yes', components: 'react' })
    })

    test('computed defaults see the arguments above them', async () => {
        const { args } = await resolve(['--auto', '--title', 'Space Race'])
        assert.equal(args.appId, 'com.example.spacerace')
    })

    test('given values win over defaults', async () => {
        const { args } = await resolve(['--auto', '--engine', 'pixi', '--components', 'vue'])
        assert.equal(args.engine, 'pixi')
        assert.equal(args.components, 'vue')
    })

    test('an argument whose when is false is left out', async () => {
        const { args } = await resolve(['--auto', '--ui', 'no'])
        assert.equal(args.ui, 'no')
        assert.equal('components' in args, false)
    })

    test('a required argument without default or flag fails', async () => {
        const args = { name: { description: 'The name', required: true } }
        await rejects(resolveArgs(args, { command: 'test', argv: ['--auto'] }), /--name is required/)
    })

    test('a given argument that its when skips fails', async () => {
        await rejects(resolve(['--auto', '--ui', 'no', '--components', 'vue']), /--components does not apply/)
    })
})

describe('interactive', () => {
    test('asks only the arguments not given, in ARGS order', async () => {
        // title, appId and ui are asked; engine comes from the flag.
        prompts.inject(['Space Race', 'com.acme.space', 'no'])
        const { args, auto } = await resolve(['--engine', 'pixi'])
        assert.equal(auto, false)
        assert.deepEqual(args, { title: 'Space Race', appId: 'com.acme.space', engine: 'pixi', ui: 'no' })
    })

    test('asks the argument when its when is true', async () => {
        prompts.inject(['vue'])
        const { args } = await resolve(['--title', 'A', '--app-id', 'com.acme.a', '--engine', 'three', '--ui', 'yes'])
        assert.equal(args.components, 'vue')
    })

    test('a given argument that its when skips fails', async () => {
        prompts.inject(['My Game', 'com.acme.game', 'three', 'no'])
        await rejects(resolve(['--components', 'vue']), /--components does not apply/)
    })

    test('cancelling fails with Cancelled', async () => {
        prompts.inject([new Error('cancel')])
        await rejects(resolve([]), /Cancelled/)
    })
})

describe('--help', () => {
    async function help(options) {
        try {
            await resolve(['--help'], options)
        } catch (error) {
            assert.ok(error instanceof CommandError)
            assert.equal(error.code, 0)
            return error.message
        }
        assert.fail('--help did not stop')
    }

    test('-h is the same as --help', async () => {
        await rejects(resolve(['-h']), /^Usage: uno test/, 0)
    })

    test('wins over invalid flags', async () => {
        await rejects(resolve(['--help', '--engine', 'unity']), /^Usage:/, 0)
    })

    test('shows usage, description and every flag', async () => {
        const text = await help({ description: 'Does test things.' })
        assert.match(text, /^Usage: uno test \[options\]\n\nDoes test things.\n\nOptions:\n/)
        for (const flag of ['--title <value>', '--app-id <value>', '--engine <value>', '--ui <value>', '--components <value>', '--auto', '-h, --help']) {
            assert.ok(text.includes(flag), `missing ${flag}`)
        }
    })

    test('shows fixed defaults, required and options, but not computed defaults', async () => {
        const text = await help()
        assert.match(text, /--title <value> +The title \(default: My Game, required\)/)
        assert.match(text, /--app-id <value> +The app id\n/)
        assert.match(text, /--engine <value> +The engine \(default: three\)\n +three, pixi\n/)
    })

    test('aligns the descriptions in one column', async () => {
        const text = await help()
        const rows = text.split('\n').filter((line) => line.startsWith('  -'))
        const columns = rows.map((line) => line.search(/(?<=\S {2,})\S/))
        assert.equal(new Set(columns).size, 1, rows.join('\n'))
    })
})

describe('commandLine', () => {
    test('lists every argument as a flag, in ARGS order', () => {
        const args = { ui: 'yes', title: 'Game', engine: 'pixi', appId: 'com.acme.game', components: 'vue' }
        assert.equal(commandLine(ARGS, args, 'test'), 'uno test --title Game --app-id com.acme.game --engine pixi --ui yes --components vue')
    })

    test('leaves out arguments that are not in args', () => {
        const args = { title: 'Game', appId: 'com.acme.game', engine: 'pixi', ui: 'no' }
        assert.equal(commandLine(ARGS, args, 'test'), 'uno test --title Game --app-id com.acme.game --engine pixi --ui no')
    })

    test('quotes values for the shell only when needed', () => {
        const line = (title) => commandLine({ title: {} }, { title }, 'test')
        assert.equal(line('My Game'), "uno test --title 'My Game'")
        assert.equal(line('Café & $HOME'), "uno test --title 'Café & $HOME'")
        assert.equal(line("Bob's Game"), `uno test --title 'Bob'\\''s Game'`)
        assert.equal(line('a.b-c_d'), 'uno test --title a.b-c_d')
    })

    test('the printed command resolves to the same args', async () => {
        prompts.inject(['My Game', 'com.acme.game', 'pixi', 'yes', 'vue'])
        const stdout = fakeStdout()
        const { args } = await resolve([], { stdout })
        // Split the printed line like a shell would, without the leading "$ uno test".
        const words = [...stdout.output.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2]).slice(3)
        const again = await resolve(['--auto', ...words])
        assert.deepEqual(again.args, args)
    })
})

describe('printed command line', () => {
    test('is printed after asking', async () => {
        prompts.inject(['pixi', 'no'])
        const stdout = fakeStdout()
        await resolve(['--title', 'My Game', '--app-id', 'com.acme.game'], { stdout })
        assert.equal(stdout.output, "$ uno test --title 'My Game' --app-id com.acme.game --engine pixi --ui no\n")
    })

    test('is not printed when everything came from flags', async () => {
        const stdout = fakeStdout()
        await resolve(['--title', 'A', '--app-id', 'com.acme.a', '--engine', 'three', '--ui', 'no'], { stdout })
        assert.equal(stdout.output, '')
    })

    test('is not printed with --auto', async () => {
        const stdout = fakeStdout()
        await resolve(['--auto'], { stdout })
        assert.equal(stdout.output, '')
    })
})
