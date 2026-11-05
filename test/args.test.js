import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
    CommandError,
    commandLine,
    defineArgs,
    fail,
    firstAsFlag,
    parseFlags,
    resolveQuestions,
    wasAsked,
} from '../lib/args.js'
import { fitGutter, textIndent } from '../lib/style.js'
import { BACKSPACE, CTRL_C, DOWN, fakeStdout, keys, plain } from './helpers.js'

// Covers each argument property; independent from any real command.
const ARGS = {
    title: { description: 'The title', default: 'My Game', required: true },
    'app-id': {
        description: 'The app id',
        default: (args) => `com.example.${args.title.toLowerCase().replaceAll(' ', '')}`,
        validate: /^[a-z]+(\.[a-z]+)+$/,
    },
    engine: { description: 'The engine', options: ['three', 'pixi'], default: 'three' },
    ui: { description: 'Add UI', options: ['yes', 'no'], default: 'yes' },
    components: {
        description: 'Components',
        options: ['react', 'vue'],
        default: 'react',
        when: (args) => args.ui === 'yes',
    },
}

// Without stdin, any question is cancelled with Ctrl+C.
// Both steps, as a command runs them: reads the flags in argv, then resolves the arguments.
// Returns { args, auto }; an error in either step rejects.
async function resolve(
    argv,
    { args = ARGS, description, stdin = keys(), stdout = fakeStdout() } = {},
) {
    const flags = parseFlags(args, { command: 'test', argv, description })
    return { args: await resolveQuestions(args, flags, { stdin, stdout }), auto: flags.auto }
}

// The command line is printed last, on its own line.
function printedCommand(stdout) {
    return plain(stdout.output)
        .split('\n')
        .map((line) => line.trim())
        .findLast((line) => line.startsWith('$ '))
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

describe('defineArgs', () => {
    test('returns the same ARGS and widens the gutter to fit their badges', () => {
        try {
            const args = { title: { badge: 'title' }, engine: { badge: 'id' }, ui: {} }
            assert.equal(defineArgs(args), args)
            assert.equal(textIndent(), ' '.repeat(' title '.length + 2))
        } finally {
            fitGutter([])
        }
    })
})

describe('fail', () => {
    test('throws a CommandError with code 1', () => {
        assert.throws(
            () => fail('boom'),
            (error) =>
                error instanceof CommandError && error.code === 1 && error.message === 'boom',
        )
    })
})

describe('parseFlags', () => {
    test('returns the given flags, --auto and the command, without asking', () => {
        const flags = parseFlags(ARGS, { command: 'test', argv: ['--engine', 'pixi', '--auto'] })
        assert.deepEqual(flags, { given: { engine: 'pixi' }, auto: true, command: 'test' })
    })

    test('--auto is false when not given', () => {
        assert.equal(parseFlags(ARGS, { command: 'test', argv: [] }).auto, false)
    })

    test('stops on --help before anything else', () => {
        assert.throws(
            () => parseFlags(ARGS, { command: 'test', argv: ['--help'] }),
            (error) => error.code === 0,
        )
    })
})

describe('flags', () => {
    test('camelCase keys are kebab-case flags', async () => {
        const { args } = await resolve(['--auto', '--app-id', 'com.acme.game'])
        assert.equal(args['app-id'], 'com.acme.game')
    })

    test('unknown flags fail and point to --help', async () => {
        await rejects(
            resolve(['--colour', 'red']),
            /Unknown option '--colour'[\s\S]*uno test --help/,
        )
    })

    test('positional arguments fail', async () => {
        await rejects(resolve(['My Game']), /Unexpected argument 'My Game'/)
    })
})

describe('validation', () => {
    test('a value outside options fails and lists them', async () => {
        await rejects(
            resolve(['--auto', '--engine', 'unity']),
            /Invalid engine: unity \(options: three, pixi\)/,
        )
    })

    test('a value that does not match validate fails', async () => {
        await rejects(resolve(['--auto', '--app-id', 'My.App']), /Invalid app-id: My.App/)
    })

    test('an empty required value fails', async () => {
        await rejects(resolve(['--auto', '--title', '  ']), /title is required/)
    })

    test('a computed default is validated too', async () => {
        await rejects(
            resolve(['--auto', '--title', '3D Game']),
            /Invalid app-id: com.example.3dgame/,
        )
    })

    test('validate can be a function that returns an error message', async () => {
        const args = {
            name: {
                description: 'The name',
                default: 'ok',
                validate: (value) => (value === 'taken' ? 'taken is taken' : true),
            },
        }
        await rejects(resolve(['--auto', '--name', 'taken'], { args }), /taken is taken/)
        assert.equal((await resolve(['--auto'], { args })).args.name, 'ok')
    })

    test('a validate function keeps the question open until it passes', async () => {
        const args = {
            name: {
                description: 'The name',
                validate: (value) => (value === 'taken' ? 'taken is taken' : true),
            },
        }
        const stdout = fakeStdout()
        const result = await resolve([], {
            args,
            stdout,
            stdin: keys(`taken\r${BACKSPACE.repeat(5)}free\r`),
        })
        assert.equal(result.args.name, 'free')
        assert.match(stdout.output, /taken is taken/)
    })

    test('flags are validated before anything is asked', async () => {
        await rejects(resolve(['--engine', 'unity']), /Invalid engine/)
    })
})

describe('--auto', () => {
    test('missing arguments take their defaults', async () => {
        const { args, auto } = await resolve(['--auto'])
        assert.equal(auto, true)
        assert.deepEqual(args, {
            title: 'My Game',
            'app-id': 'com.example.mygame',
            engine: 'three',
            ui: 'yes',
            components: 'react',
        })
    })

    test('computed defaults see the arguments above them', async () => {
        const { args } = await resolve(['--auto', '--title', 'Space Race'])
        assert.equal(args['app-id'], 'com.example.spacerace')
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
        await rejects(resolve(['--auto'], { args }), /--name is required/)
    })

    test('a given argument that its when skips fails', async () => {
        await rejects(
            resolve(['--auto', '--ui', 'no', '--components', 'vue']),
            /--components does not apply/,
        )
    })
})

describe('interactive', () => {
    test('asks only the arguments not given, in ARGS order', async () => {
        // title, app-id and ui are asked; engine comes from the flag.
        const stdin = keys('Space Race\r', 'com.acme.space\r', `${DOWN}\r`)
        const { args, auto } = await resolve(['--engine', 'pixi'], { stdin })
        assert.equal(auto, false)
        assert.deepEqual(args, {
            title: 'Space Race',
            'app-id': 'com.acme.space',
            engine: 'pixi',
            ui: 'no',
        })
    })

    test('asks the argument when its when is true', async () => {
        const stdin = keys(`${DOWN}\r`)
        const { args } = await resolve(
            ['--title', 'A', '--app-id', 'com.acme.a', '--engine', 'three', '--ui', 'yes'],
            { stdin },
        )
        assert.equal(args.components, 'vue')
    })

    test('Enter takes the defaults, computed ones included', async () => {
        const stdin = keys('Space Race\r', '\r', '\r', '\r', '\r')
        const { args } = await resolve([], { stdin })
        assert.deepEqual(args, {
            title: 'Space Race',
            'app-id': 'com.example.spacerace',
            engine: 'three',
            ui: 'yes',
            components: 'react',
        })
    })

    test('a select starts on its default', async () => {
        const args = { ...ARGS, engine: { ...ARGS.engine, default: 'pixi' } }
        const stdin = keys('\r')
        const result = await resolve(['--title', 'A', '--app-id', 'com.acme.a', '--ui', 'no'], {
            args,
            stdin,
        })
        assert.equal(result.args.engine, 'pixi')
    })

    test('an invalid answer is asked again', async () => {
        // The error keeps the question open with the text typed, so the fix goes in the same keys.
        const stdin = keys(
            'My Game\r',
            `Bad Id\r${BACKSPACE.repeat(6)}com.acme.game\r`,
            '\r',
            `${DOWN}\r`,
        )
        const { args } = await resolve([], { stdin })
        assert.equal(args['app-id'], 'com.acme.game')
    })

    test('a given argument that its when skips fails', async () => {
        const stdin = keys('\r', '\r', '\r', `${DOWN}\r`)
        await rejects(resolve(['--components', 'vue'], { stdin }), /--components does not apply/)
    })

    test('Ctrl+C fails with Cancelled', async () => {
        await rejects(resolve([], { stdin: keys(`My${CTRL_C}`) }), /Cancelled/)
    })

    test('without a terminal, a missing argument fails and names the flags to pass', async () => {
        const stdin = keys()
        stdin.isTTY = false
        await rejects(
            resolve(['--title', 'A', '--app-id', 'com.acme.a'], { stdin }),
            /no terminal to ask --engine, --ui, --components\. Pass them as flags, or --auto/,
        )
    })

    test('without a terminal on stdout, a missing argument fails too', async () => {
        const stdout = fakeStdout()
        stdout.isTTY = false
        await rejects(resolve([], { stdout }), /no terminal to ask --title/)
    })

    test('without a terminal, everything given as flags works', async () => {
        const stdin = keys()
        stdin.isTTY = false
        const { args } = await resolve(
            ['--title', 'A', '--app-id', 'com.acme.a', '--engine', 'three', '--ui', 'no'],
            { stdin },
        )
        assert.equal(args.engine, 'three')
    })

    test('without a terminal, --auto works', async () => {
        const stdin = keys()
        stdin.isTTY = false
        const { args } = await resolve(['--auto'], { stdin })
        assert.equal(args.title, 'My Game')
    })

    test('nothing is drawn when everything came from flags', async () => {
        const stdout = fakeStdout()
        await resolve(
            ['--title', 'A', '--app-id', 'com.acme.a', '--engine', 'three', '--ui', 'no'],
            { stdout },
        )
        assert.equal(stdout.output, '')
    })
})

describe('options with labels', () => {
    const args = {
        engine: {
            description: 'The engine',
            options: [{ value: 'three', label: 'Three.js', hint: '(recommended)' }, 'pixi'],
            default: 'three',
        },
    }

    test('flags take the value', async () => {
        const result = await resolve(['--auto', '--engine', 'pixi'], { args })
        assert.equal(result.args.engine, 'pixi')
    })

    test('a label is not a valid value, and the error lists the values', async () => {
        await rejects(
            resolve(['--auto', '--engine', 'Three.js'], { args }),
            /Invalid engine: Three.js \(options: three, pixi\)/,
        )
    })

    test('answering returns the value', async () => {
        const result = await resolve([], { args, stdin: keys('\r') })
        assert.equal(result.args.engine, 'three')
    })

    test('--help lists the values', async () => {
        await rejects(resolve(['--help'], { args }), /\n +three, pixi/, 0)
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
        for (const flag of [
            '--title <value>',
            '--app-id <value>',
            '--engine <value>',
            '--ui <value>',
            '--components <value>',
            '--auto',
            '-h, --help',
        ]) {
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
        const args = {
            ui: 'yes',
            title: 'Game',
            engine: 'pixi',
            'app-id': 'com.acme.game',
            components: 'vue',
        }
        assert.equal(
            commandLine(ARGS, args, 'test'),
            'uno test --title Game --app-id com.acme.game --engine pixi --ui yes --components vue',
        )
    })

    test('leaves out arguments that are not in args', () => {
        const args = { title: 'Game', 'app-id': 'com.acme.game', engine: 'pixi', ui: 'no' }
        assert.equal(
            commandLine(ARGS, args, 'test'),
            'uno test --title Game --app-id com.acme.game --engine pixi --ui no',
        )
    })

    test('quotes values for the shell only when needed', () => {
        const line = (title) => commandLine({ title: {} }, { title }, 'test')
        assert.equal(line('My Game'), "uno test --title 'My Game'")
        assert.equal(line('Café & $HOME'), "uno test --title 'Café & $HOME'")
        assert.equal(line("Bob's Game"), `uno test --title 'Bob'\\''s Game'`)
        assert.equal(line('a.b-c_d'), 'uno test --title a.b-c_d')
    })

    test('the printed command resolves to the same args', async () => {
        const stdin = keys('\r', 'com.acme.game\r', `${DOWN}\r`, '\r', `${DOWN}\r`)
        const stdout = fakeStdout()
        const { args } = await resolve([], { stdin, stdout })
        // Split the printed line like a shell would, without the leading "$ uno test".
        const words = [...printedCommand(stdout).matchAll(/'([^']*)'|(\S+)/g)]
            .map((match) => match[1] ?? match[2])
            .slice(3)
        const again = await resolve(['--auto', ...words])
        assert.deepEqual(again.args, args)
    })
})

describe('firstAsFlag', () => {
    test('takes a first argument that is not a flag as the flag given', () => {
        assert.deepEqual(firstAsFlag(['ios', '--auto'], 'platform'), [
            '--platform',
            'ios',
            '--auto',
        ])
    })

    test('leaves the arguments as they are when the first is a flag, or there is none', () => {
        assert.deepEqual(firstAsFlag(['--platform', 'ios'], 'platform'), ['--platform', 'ios'])
        assert.deepEqual(firstAsFlag([], 'platform'), [])
    })
})

describe('options with when', () => {
    const ARGS_WHEN = {
        action: {
            description: 'The action',
            options: ['create', { value: 'forget', when: () => false }],
            default: 'create',
        },
    }

    test('leave out the options whose when is false', async () => {
        await rejects(resolve(['--action', 'forget'], { args: ARGS_WHEN }), /options: create\)/)
        const { args } = await resolve([], { args: ARGS_WHEN, stdin: keys(`${DOWN}\r`) })
        assert.equal(args.action, 'create')
    })

    test('are all listed in --help', async () => {
        await rejects(resolve(['--help'], { args: ARGS_WHEN }), /create, forget/, 0)
    })
})

describe('options as a function', () => {
    const FOUND = {
        engine: {
            description: 'The engine',
            options: () => [{ value: 'three', label: 'Three.js' }, 'pixi'],
        },
    }

    test('are asked as a select', async () => {
        const { args } = await resolve([], { args: FOUND, stdin: keys(`${DOWN}\r`) })
        assert.equal(args.engine, 'pixi')
    })

    test('check the flags', async () => {
        const { args } = await resolve(['--engine', 'pixi'], { args: FOUND })
        assert.equal(args.engine, 'pixi')
        await rejects(resolve(['--engine', 'babylon'], { args: FOUND }), /options: three, pixi/)
    })

    test('take the aliases of an option as flags', async () => {
        const args = {
            engine: {
                description: 'The engine',
                options: () => [{ value: 'three', aliases: ['3'] }],
            },
        }
        const { args: resolved } = await resolve(['--engine', '3'], { args })
        assert.equal(resolved.engine, '3')
    })

    test('are not called for --help, nor listed in it', async () => {
        let calls = 0
        const args = { engine: { description: 'The engine', options: () => (calls++, ['three']) } }
        await rejects(resolve(['--help'], { args }), /--engine <value>  The engine\n/, 0)
        assert.equal(calls, 0)
    })
})

describe('ask: false', () => {
    const NEVER_ASKED = {
        engine: { description: 'The engine', options: ['three', 'pixi'], default: 'three' },
        config: {
            description: 'Config file',
            default: 'uno.config.json',
            validate: (value) => value.endsWith('.json') || `uno.config.json: ${value}`,
            ask: false,
        },
    }

    test('is not asked: it takes its default', async () => {
        // Only engine is asked.
        const stdout = fakeStdout()
        const { args } = await resolve([], { args: NEVER_ASKED, stdin: keys('\r'), stdout })
        assert.deepEqual(args, { engine: 'three', config: 'uno.config.json' })
        assert.doesNotMatch(plain(stdout.output), /Config file/)
    })

    test('takes the flag when given', async () => {
        const { args } = await resolve(['--engine', 'pixi', '--config', 'other.json'], {
            args: NEVER_ASKED,
        })
        assert.equal(args.config, 'other.json')
    })

    test('an invalid default fails instead of asking', async () => {
        const args = { ...NEVER_ASKED, config: { ...NEVER_ASKED.config, default: 'missing' } }
        await rejects(resolve(['--engine', 'pixi'], { args }), /uno.config.json: missing/)
    })

    test('without a terminal, it is not a missing flag', async () => {
        const stdin = keys()
        stdin.isTTY = false
        const { args } = await resolve(['--engine', 'pixi'], { args: NEVER_ASKED, stdin })
        assert.equal(args.config, 'uno.config.json')
    })

    test('is left out of the printed command line unless given', async () => {
        const stdout = fakeStdout()
        await resolve([], { args: NEVER_ASKED, stdin: keys('\r'), stdout })
        assert.equal(printedCommand(stdout), '$ uno test --engine three')

        const given = fakeStdout()
        await resolve(['--config', 'other.json'], {
            args: NEVER_ASKED,
            stdin: keys('\r'),
            stdout: given,
        })
        assert.equal(printedCommand(given), '$ uno test --engine three --config other.json')
    })

    test('can be a function of the arguments above it', async () => {
        const args = {
            ...NEVER_ASKED,
            config: { ...NEVER_ASKED.config, ask: (answers) => answers.engine === 'pixi' },
        }
        // With three it is not asked; with pixi it is, and the default is filled in.
        const three = await resolve(['--engine', 'three'], { args })
        assert.equal(three.args.config, 'uno.config.json')
        const pixi = await resolve(['--engine', 'pixi'], { args, stdin: keys('\r') })
        assert.equal(pixi.args.config, 'uno.config.json')
        const stdin = keys()
        stdin.isTTY = false
        await rejects(resolve(['--engine', 'pixi'], { args, stdin }), /no terminal to ask --config/)
    })

    test('can be async', async () => {
        const args = {
            ...NEVER_ASKED,
            config: { ...NEVER_ASKED.config, ask: async (answers) => answers.engine === 'pixi' },
        }
        const three = await resolve(['--engine', 'three'], { args })
        assert.equal(three.args.config, 'uno.config.json')
        assert.equal(wasAsked(three.args), false)
        const pixi = await resolve(['--engine', 'pixi'], { args, stdin: keys('\r') })
        assert.equal(wasAsked(pixi.args), true)
    })

    test('the command line is not printed when only it was left out', async () => {
        const stdout = fakeStdout()
        await resolve(['--engine', 'pixi'], { args: NEVER_ASKED, stdout })
        assert.equal(stdout.output, '')
    })
})

describe('printed command line', () => {
    test('is printed after asking', async () => {
        const stdin = keys(`${DOWN}\r`, `${DOWN}\r`)
        const stdout = fakeStdout()
        await resolve(['--title', 'My Game', '--app-id', 'com.acme.game'], { stdin, stdout })
        assert.ok(
            plain(stdout.output).endsWith(
                "\n       $ uno test --title 'My Game' --app-id com.acme.game --engine pixi --ui no\n",
            ),
        )
    })

    test('is not printed when everything came from flags', async () => {
        const stdout = fakeStdout()
        await resolve(
            ['--title', 'A', '--app-id', 'com.acme.a', '--engine', 'three', '--ui', 'no'],
            { stdout },
        )
        assert.equal(stdout.output, '')
    })

    test('is not printed with printCommand: false', async () => {
        const stdin = keys(`${DOWN}\r`, `${DOWN}\r`)
        const stdout = fakeStdout()
        const flags = parseFlags(ARGS, {
            command: 'test',
            argv: ['--title', 'A', '--app-id', 'com.acme.a'],
        })
        await resolveQuestions(ARGS, flags, { stdin, stdout, printCommand: false })
        assert.equal(printedCommand(stdout), undefined)
    })

    test('is not printed with --auto', async () => {
        const stdout = fakeStdout()
        await resolve(['--auto'], { stdout })
        assert.equal(stdout.output, '')
    })
})
