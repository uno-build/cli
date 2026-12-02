import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { CommandError, defineArgs, parseFlags, resolveArgs, usage } from '../lib/args.js'
import { Done } from '../lib/output.js'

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

// Both steps, as a command runs them: reads the flags in argv, then resolves the arguments.
function resolve(argv, { args = ARGS, description } = {}) {
    return resolveArgs(args, parseFlags(args, { command: 'test', argv, description }))
}

// Asserts that fn throws a CommandError whose message matches, and returns it.
function throws(fn, message, { code, exitCode } = {}) {
    let thrown
    assert.throws(fn, (error) => {
        assert.ok(error instanceof CommandError, error)
        assert.match(error.message, message)
        if (code) assert.equal(error.code, code)
        if (exitCode) assert.equal(error.exitCode, exitCode)
        thrown = error
        return true
    })
    return thrown
}

// The usage that --help finishes with.
function help(argv, options) {
    try {
        resolve(argv, options)
    } catch (error) {
        if (error instanceof Done) return error.data
        throw error
    }
    assert.fail('--help did not finish')
}

describe('flags', () => {
    test('camelCase keys are kebab-case flags', () => {
        assert.equal(resolve(['--app-id', 'com.acme.game'])['app-id'], 'com.acme.game')
    })

    test('a flag that does not exist is a usage error that points to --help', () => {
        const error = throws(() => resolve(['--nope', 'x']), /Unknown option '--nope'/, {
            code: 'usage',
            exitCode: 2,
        })
        assert.match(error.details.hint, /uno test --help/)
    })

    test('a bare value goes to the argument whose options have it, in any order', () => {
        assert.deepEqual(
            resolve(['vue', 'pixi']).args,
            resolve(['--engine', 'pixi', '--components', 'vue']).args,
        )
    })

    test('a bare value that no option has is a usage error', () => {
        const error = throws(() => resolve(['stray']), /Unexpected argument: stray/, {
            code: 'usage',
            exitCode: 2,
        })
        assert.match(error.details.hint, /uno test --help/)
    })

    test('a bare value for an argument given already is a usage error', () => {
        throws(
            () => resolve(['pixi', '--engine', 'three']),
            /pixi is for --engine, which is given already/,
            { code: 'usage' },
        )
        throws(() => resolve(['pixi', 'three']), /three is for --engine/, { code: 'usage' })
    })

    test('booleans and options that are a function take no bare value', () => {
        const args = {
            wait: { description: 'Wait', type: 'boolean', default: false },
            device: { description: 'The device', options: () => ['phone'] },
        }
        throws(() => resolve(['true'], { args }), /Unexpected argument: true/)
        throws(() => resolve(['phone'], { args }), /Unexpected argument: phone/)
    })

    test('two arguments with the same option cannot be defined', () => {
        assert.throws(
            () =>
                defineArgs({ engine: { options: ['none'] }, ui: { options: [{ value: 'none' }] } }),
            /none is an option of --engine and --ui/,
        )
    })

    test('no command has an option in two of its arguments', async () => {
        const { readdirSync } = await import('node:fs')
        const root = new URL('../commands/', import.meta.url)
        const modules = readdirSync(root, { recursive: true }).filter((file) =>
            file.endsWith('args.mjs'),
        )
        assert.ok(modules.length > 0)
        for (const file of modules) {
            const { ARGS } = await import(new URL(file, root))
            if (ARGS) assert.doesNotThrow(() => defineArgs(ARGS), file)
        }
    })

    test('--auto is not a flag anymore', () => {
        throws(() => resolve(['--auto']), /Unknown option '--auto'/, { code: 'usage' })
    })
})

describe('defaults', () => {
    test('missing arguments take their defaults, without asking', () => {
        assert.deepEqual(resolve([]), {
            title: 'My Game',
            'app-id': 'com.example.mygame',
            engine: 'three',
            ui: 'yes',
            components: 'react',
        })
    })

    test('computed defaults see the arguments above them', () => {
        assert.equal(resolve(['--title', 'Space Race'])['app-id'], 'com.example.spacerace')
    })

    test('given values win over defaults', () => {
        const args = resolve(['--engine', 'pixi', '--components', 'vue'])
        assert.equal(args.engine, 'pixi')
        assert.equal(args.components, 'vue')
    })

    test('an argument whose when is false is left out', () => {
        assert.equal('components' in resolve(['--ui', 'no']), false)
    })

    test('a given argument that its when skips is arg_not_applicable', () => {
        const error = throws(
            () => resolve(['--ui', 'no', '--components', 'vue']),
            /--components does not apply/,
            { code: 'arg_not_applicable', exitCode: 2 },
        )
        assert.equal(error.details.arg, 'components')
    })
})

describe('missing_arg', () => {
    test('an argument without default nor flag fails, naming it', () => {
        const args = { name: { description: 'The name' } }
        const error = throws(() => resolve([], { args }), /--name is required/, {
            code: 'missing_arg',
            exitCode: 2,
        })
        assert.equal(error.details.arg, 'name')
        assert.equal(error.details.description, 'The name')
        assert.equal(error.details.options, undefined)
    })

    test('lists the options, found at run time too, to pass next time', () => {
        const args = {
            device: {
                description: 'The device',
                options: () => [
                    { value: 'A1', label: 'iPhone', hint: '(booted)', aliases: ['iPhone'] },
                    'B2',
                ],
            },
        }
        const error = throws(() => resolve([], { args }), /--device is required/, {
            code: 'missing_arg',
        })
        assert.deepEqual(error.details.options, [
            { value: 'A1', label: 'iPhone', hint: '(booted)' },
            { value: 'B2', label: undefined, hint: undefined },
        ])
    })

    test('ask has no effect: the default is taken all the same', () => {
        const args = {
            config: { description: 'Config', default: 'uno.config.json', ask: () => true },
        }
        assert.equal(resolve([], { args }).config, 'uno.config.json')
    })
})

describe('invalid_arg', () => {
    test('a value outside options fails and lists them', () => {
        const error = throws(
            () => resolve(['--engine', 'unity']),
            /Invalid engine: unity \(options: three, pixi\)/,
            { code: 'invalid_arg', exitCode: 2 },
        )
        assert.equal(error.details.arg, 'engine')
        assert.equal(error.details.value, 'unity')
        assert.deepEqual(
            error.details.options.map((option) => option.value),
            ['three', 'pixi'],
        )
    })

    test('a value that does not match validate fails', () => {
        throws(() => resolve(['--app-id', 'My.App']), /Invalid app-id: My.App/, {
            code: 'invalid_arg',
        })
    })

    test('an empty required value fails', () => {
        throws(() => resolve(['--title', '  ']), /title is required/, { code: 'invalid_arg' })
    })

    test('a computed default is validated too', () => {
        throws(() => resolve(['--title', '3D Game']), /Invalid app-id: com.example.3dgame/, {
            code: 'invalid_arg',
        })
    })

    test('validate can be a function that returns an error message', () => {
        const args = {
            name: {
                description: 'The name',
                default: 'ok',
                validate: (value) => value !== 'taken' || `${value} is taken`,
            },
        }
        throws(() => resolve(['--name', 'taken'], { args }), /taken is taken/)
        assert.equal(resolve([], { args }).name, 'ok')
    })

    test('flags are checked before anything else', () => {
        let calls = 0
        const args = {
            engine: { description: 'The engine', options: ['three'] },
            later: { description: 'Later', default: () => (calls++, 'x') },
        }
        throws(() => resolve(['--engine', 'pixi'], { args }), /Invalid engine/)
        assert.equal(calls, 0)
    })
})

describe('options', () => {
    test('a label is not a valid value, and the error lists the values', () => {
        const args = {
            engine: {
                description: 'The engine',
                options: [{ value: 'three', label: 'Three.js' }, 'pixi'],
                default: 'three',
            },
        }
        assert.equal(resolve(['--engine', 'pixi'], { args }).engine, 'pixi')
        throws(
            () => resolve(['--engine', 'Three.js'], { args }),
            /Invalid engine: Three.js \(options: three, pixi\)/,
        )
    })

    test('options whose when is false are left out', () => {
        const args = {
            action: {
                description: 'The action',
                options: ['create', { value: 'forget', when: () => false }],
                default: 'create',
            },
        }
        throws(() => resolve(['--action', 'forget'], { args }), /options: create\)/)
    })

    test('aliases of an option are valid flags', () => {
        const args = {
            engine: {
                description: 'The engine',
                options: () => [{ value: 'three', aliases: ['3'] }],
            },
        }
        assert.equal(resolve(['--engine', '3'], { args }).engine, '3')
    })
})

describe('type boolean', () => {
    const args = {
        engine: { description: 'The engine', options: ['three'], default: 'three' },
        'exit-on-error': { description: 'Exit on error', type: 'boolean' },
    }

    test('is true when its flag is given, without a value, and false when not', () => {
        assert.equal(resolve(['--exit-on-error'], { args })['exit-on-error'], true)
        assert.equal(resolve([], { args })['exit-on-error'], false)
    })

    test('is in --help as a boolean', () => {
        assert.equal(help(['--help'], { args }).args[1].type, 'boolean')
    })
})

describe('options that are a function of the arguments above', () => {
    // As --device of uno run, whose options are the devices of the platform given before it.
    const args = {
        platform: { description: 'Platform', options: ['ios', 'android'], default: 'ios' },
        device: {
            description: 'Device',
            options: (answers) => (answers.platform === 'ios' ? ['iPhone'] : ['Pixel']),
        },
    }

    test('check the flag with the arguments above it, whatever the order of the flags', () => {
        assert.equal(
            resolve(['--device', 'Pixel', '--platform', 'android'], { args }).device,
            'Pixel',
        )
        throws(() => resolve(['--device', 'Pixel'], { args }), /options: iPhone/)
    })
})

describe('--help', () => {
    test('finishes with the usage as the result', () => {
        const data = help(['--help'], { description: 'Creates things.' })
        assert.equal(data.command, 'uno test')
        assert.equal(data.description, 'Creates things.')
        assert.deepEqual(
            data.args.map((arg) => arg.flag),
            ['--title', '--app-id', '--engine', '--ui', '--components'],
        )
    })

    test('-h is the same as --help, and wins over invalid flags', () => {
        assert.deepEqual(help(['-h']), help(['--help']))
        assert.deepEqual(help(['--engine', 'unity', '--help']), help(['--help']))
    })

    test('has fixed defaults, required and options, but not computed defaults', () => {
        const { args } = help(['--help'])
        const byName = Object.fromEntries(args.map((arg) => [arg.name, arg]))
        assert.equal(byName.title.default, 'My Game')
        assert.equal(byName.title.required, true)
        assert.equal('default' in byName['app-id'], false)
        assert.deepEqual(
            byName.engine.options.map((option) => option.value),
            ['three', 'pixi'],
        )
        assert.equal(byName.components.conditional, true)
    })

    test('lists every option, those with a when that is false too', () => {
        const args = {
            action: {
                description: 'The action',
                options: ['create', { value: 'forget', when: () => false }],
            },
        }
        assert.deepEqual(
            usage(args).args[0].options.map((option) => option.value),
            ['create', 'forget'],
        )
    })

    test('does not call options found at run time, nor lists them', () => {
        let calls = 0
        const args = { engine: { description: 'The engine', options: () => (calls++, ['three']) } }
        const data = help(['--help'], { args })
        assert.equal('options' in data.args[0], false)
        assert.equal(calls, 0)
    })
})
