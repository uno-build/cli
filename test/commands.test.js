import { symbols } from '../tui/lib/symbols.js'
// The commands as an agent runs them: the events they print, one JSON per line, and their exit
// codes. Each one runs in a process of its own, in a project made for the test.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { listBuilds } from '../lib/builds.js'
const UNO = join(import.meta.dirname, '../bin/uno.js')

// Its real path, as process.cwd() of the commands has it: /var of macOS is a link to /private/var.
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uno-commands-')))
after(() => rmSync(dir, { recursive: true, force: true }))

// Runs uno with args in cwd; returns { code, events, stderr }. Every line of stdout must be an
// event.
function uno(args, { cwd = dir, input, env } = {}) {
    const result = spawnSync(process.execPath, [UNO, ...args], {
        cwd,
        input,
        encoding: 'utf8',
        ...(env ? { env } : {}),
    })
    const events = result.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const event = JSON.parse(line)
            assert.equal(typeof event.type, 'string', line)
            return event
        })
    return { code: result.status, events, stderr: result.stderr }
}

// A project with a web bundle of src/main.ts.
function project(name, main) {
    const root = join(dir, name)
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src/main.ts'), main)
    writeFileSync(
        join(root, 'uno.config.json'),
        JSON.stringify({
            entry: 'src/main.ts',
            dist: 'dist',
            // Relative to dist.
            bundles: { web: { output: 'web.js', minify: false } },
        }),
    )
    writeFileSync(join(root, 'package.json'), '{ "name": "game" }')
    return root
}

describe('uno', () => {
    test('--help is a result with the commands', () => {
        const { code, events } = uno(['--help'])
        assert.equal(code, 0)
        assert.equal(events.length, 1)
        assert.equal(events[0].type, 'result')
        const devices = events[0].data.commands.find((entry) => entry.command === 'uno devices')
        assert.match(devices.description, /^Lists the simulators/)
        assert.ok(events[0].data.args.some((arg) => arg.flag === '--version'))
    })

    test('--help lists the commands in the order of the docs', () => {
        const { pages } = JSON.parse(readFileSync(new URL('../skills/uno-cli/commands/meta.json', import.meta.url), 'utf8'))
        const { events } = uno(['--help'])
        assert.deepEqual(
            events[0].data.commands.map((entry) => entry.command),
            pages.filter((page) => page !== 'uno').map((page) => `uno ${page}`),
        )
    })

    test('--version is a result with the version of package.json', () => {
        const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
        for (const flag of ['--version', '-v']) {
            const { code, events } = uno([flag])
            assert.equal(code, 0)
            assert.deepEqual(events, [{ type: 'result', data: { version } }])
        }
    })

    test('an unknown command is a usage error with exit code 2', () => {
        const { code, events } = uno(['nope'])
        assert.equal(code, 2)
        assert.deepEqual(
            events.map((event) => [event.type, event.code]),
            [['error', 'usage']],
        )
    })

    test('UNO_OUTPUT=human prints the events as text, with the same exit codes', () => {
        const run = (args) =>
            spawnSync(process.execPath, [UNO, ...args], {
                cwd: dir,
                encoding: 'utf8',
                env: { ...process.env, UNO_OUTPUT: 'human', NO_COLOR: '1' },
            })
        const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
        const shown = run(['--version'])
        assert.equal(shown.status, 0)
        assert.equal(shown.stdout, `version  ${version}\n`)
        const unknown = run(['nope'])
        assert.equal(unknown.status, 2)
        assert.ok(unknown.stdout.startsWith(symbols.failure + ' Unknown command: nope\n'))
        const help = run(['doctor', '--help'])
        assert.equal(help.status, 0)
        assert.match(help.stdout, /\nUSAGE\n {2}\$ uno doctor\n/)
        const commands = run(['--help'])
        assert.match(commands.stdout, /^VERSION\n {2}uno\/.*\n\nUSAGE\n {2}\$ uno \[COMMAND\]\n/)
        assert.match(commands.stdout, /\n {2}doctor +Checks that the environment/)
    })

    test('UNO_OUTPUT=ndjson keeps the NDJSON', () => {
        const { code, events } = uno(['--version'], { env: { ...process.env, UNO_OUTPUT: 'ndjson' } })
        assert.equal(code, 0)
        assert.equal(events[0].type, 'result')
    })

    test('without a terminal, no command is the help', () => {
        const { code, events } = uno([])
        assert.equal(code, 0)
        assert.equal(events[0].type, 'result')
    })
})

describe('uno <command> --help', () => {
    test('is a result with the usage, generated from its ARGS', () => {
        const { code, events } = uno(['run', '--help'])
        assert.equal(code, 0)
        assert.equal(events[0].data.command, 'uno run')
        assert.ok(events[0].data.args.some((arg) => arg.flag === '--platform'))
    })
})

describe('uno bundle', () => {
    test('has a step for the bundle, and its files and packages in the result', () => {
        const root = project('ok', 'export const answer: number = 42\nconsole.log(answer)\n')
        const { code, events } = uno(['bundle', '--platform', 'web'], { cwd: root })
        assert.equal(code, 0)
        assert.deepEqual(
            events.filter((event) => event.type === 'step').map((event) => event.status),
            ['start', 'done'],
        )
        const result = events.at(-1)
        assert.equal(result.type, 'result')
        const [bundle] = result.data.bundles
        assert.equal(bundle.platform, 'web')
        assert.deepEqual(
            bundle.files.map((file) => file.file),
            [join(root, 'dist/web.js'), join(root, 'dist/web.js.map')],
        )
        assert.ok(bundle.files[0].size > 0)
        assert.equal(bundle.packages[0].name, 'app')

        // Inside the bundling step: structured artifact event with file size and module breakdown.
        const stepId = events.find((event) => event.type === 'step').id
        const artifact = events.find((event) => event.type === 'artifact' && event.parent === stepId)
        assert.equal(artifact.file, join(root, 'dist/web.js'))
        assert.equal(artifact.size, bundle.files[0].size)
        assert.equal(artifact.gzip, bundle.files[0].gzip)
        assert.deepEqual(artifact.modules, bundle.packages)
    })

    test('reports the weight of each module inside the bundling step', () => {
        const root = project('modules', "import { hi } from 'demo-lib'\nconsole.log(hi())\n")
        mkdirSync(join(root, 'node_modules/demo-lib'), { recursive: true })
        writeFileSync(join(root, 'node_modules/demo-lib/package.json'), JSON.stringify({ name: 'demo-lib', main: 'index.js' }))
        writeFileSync(join(root, 'node_modules/demo-lib/index.js'), `export const hi = () => ${JSON.stringify('x'.repeat(2048))}\n`)
        const { code, events } = uno(['bundle', '--platform', 'web'], { cwd: root })
        assert.equal(code, 0)
        const stepId = events.find((event) => event.type === 'step').id
        const artifact = events.find((event) => event.type === 'artifact' && event.parent === stepId)
        assert.equal(artifact.file, join(root, 'dist/web.js'))
        assert.deepEqual(
            artifact.modules.map((mod) => mod.name),
            ['demo-lib', 'app'],
        )
        assert.ok(artifact.modules[0].size > 2048)
    })

    test('transpiles TypeGPU "use gpu" functions when transforms includes "typegpu"', () => {
        const root = project(
            'typegpu',
            'const double = (x: number) => {\n    "use gpu"\n    return x * 2\n}\nconsole.log(double(21))\n',
        )
        const config = JSON.parse(readFileSync(join(root, 'uno.config.json'), 'utf8'))
        writeFileSync(
            join(root, 'uno.config.json'),
            JSON.stringify({ ...config, transforms: ['typegpu'] }),
        )
        const { code, events } = uno(['bundle', '--platform', 'web'], { cwd: root })
        assert.equal(code, 0)
        assert.deepEqual(events.at(-1).data.bundles[0].transforms, ['typegpu'])
        const bundled = readFileSync(join(root, 'dist/web.js'), 'utf8')
        assert.match(bundled, /__TYPEGPU_META__/)
    })

    test('does not transpile TypeGPU without the "typegpu" transform in uno.config.json', () => {
        const root = project(
            'typegpu-off',
            'const double = (x: number) => {\n    "use gpu"\n    return x * 2\n}\nconsole.log(double(21))\n',
        )
        writeFileSync(
            join(root, 'package.json'),
            JSON.stringify({ name: 'game', dependencies: { typegpu: '^0.12.11' } }),
        )
        const { code, events } = uno(['bundle', '--platform', 'web'], { cwd: root })
        assert.equal(code, 0)
        assert.deepEqual(events.at(-1).data.bundles[0].transforms, [])
        const bundled = readFileSync(join(root, 'dist/web.js'), 'utf8')
        assert.doesNotMatch(bundled, /__TYPEGPU_META__/)
    })

    test('loads a project-installed unplugin-typegpu via its ESM export', () => {
        const root = project(
            'typegpu-local',
            'const triple = (x: number) => {\n    "use gpu"\n    return x * 3\n}\nconsole.log(triple(14))\n',
        )
        const config = JSON.parse(readFileSync(join(root, 'uno.config.json'), 'utf8'))
        writeFileSync(
            join(root, 'uno.config.json'),
            JSON.stringify({ ...config, transforms: ['typegpu'] }),
        )
        mkdirSync(join(root, 'node_modules'), { recursive: true })
        symlinkSync(
            join(import.meta.dirname, '../node_modules/unplugin-typegpu'),
            join(root, 'node_modules/unplugin-typegpu'),
            'junction',
        )
        const { code } = uno(['bundle', '--platform', 'web'], { cwd: root })
        assert.equal(code, 0)
        const bundled = readFileSync(join(root, 'dist/web.js'), 'utf8')
        assert.match(bundled, /__TYPEGPU_META__/)
    })

    test('rejects unknown or conflicting transforms in uno.config.json', () => {
        const root = project('bad-transforms', 'console.log(1)\n')
        const config = JSON.parse(readFileSync(join(root, 'uno.config.json'), 'utf8'))

        writeFileSync(
            join(root, 'uno.config.json'),
            JSON.stringify({ ...config, transforms: ['nope'] }),
        )
        assert.equal(uno(['bundle', '--platform', 'web'], { cwd: root }).events.at(-1).code, 'invalid_config')

        writeFileSync(
            join(root, 'uno.config.json'),
            JSON.stringify({ ...config, transforms: ['solid', 'react'] }),
        )
        assert.equal(uno(['bundle', '--platform', 'web'], { cwd: root }).events.at(-1).code, 'invalid_config')
    })

    test('a syntax error is a bundle_failed error with each error of esbuild', () => {
        const root = project('broken', 'const answer: number =\n')
        const { code, events } = uno(['bundle', '--platform', 'web'], { cwd: root })
        assert.equal(code, 1)
        const error = events.at(-1)
        assert.equal(error.type, 'error')
        assert.equal(error.code, 'bundle_failed')
        assert.equal(error.errors[0].file, 'src/main.ts')
        assert.equal(error.errors[0].line, 2)
        assert.equal(events.filter((event) => event.type === 'error').length, 1)
    })

    test('a config file that does not exist is an invalid_arg error with exit code 2', () => {
        const { code, events } = uno(['bundle', '--config', 'nope.json'])
        assert.equal(code, 2)
        assert.equal(events.at(-1).code, 'invalid_arg')
    })

    test('an invalid uno.config.json is an invalid_config error', () => {
        const root = project('no-output', '')
        writeFileSync(
            join(root, 'uno.config.json'),
            JSON.stringify({ entry: 'src/main.ts', dist: 'dist', bundles: { web: {} } }),
        )
        const { code, events } = uno(['bundle', '--platform', 'web'], { cwd: root })
        assert.equal(code, 1)
        assert.equal(events.at(-1).code, 'invalid_config')
    })
})

describe('uno run --build', () => {
    // A project whose history has the builds given, as manifests with their files.
    function history(name, builds) {
        const root = project(name, '')
        for (const build of builds) {
            const folder = join(root, 'dist/builds', build.id)
            mkdirSync(folder, { recursive: true })
            for (const key of ['ipa', 'app', 'aab', 'apk']) if (build[key]) writeFileSync(join(folder, build[key]), '')
            writeFileSync(join(folder, 'build.json'), JSON.stringify({ created: '2026-12-03T10:00:00.000Z', status: 'built', ...build }))
        }
        return root
    }
    const run = (root, args) => uno(['run', ...args], { cwd: root }).events.at(-1)

    test('installs a build that installs somewhere, and says why one does not', () => {
        const root = history('installs', [
            { id: 'aab', platform: 'android', format: 'aab', signing: 'keystore', aab: 'game.aab' },
            { id: 'store', platform: 'ios', target: 'device', distribution: 'app-store', signing: 'managed', ipa: 'Game.ipa' },
            { id: 'unsigned', platform: 'android', format: 'apk', signing: 'unsigned', apk: 'game.apk' },
            { id: 'failed', platform: 'android', status: 'failed' },
        ])
        assert.equal(run(root, ['--build', 'missing']).code, 'not_found')
        for (const id of ['aab', 'store', 'unsigned', 'failed']) {
            assert.equal(run(root, ['--build', id]).code, 'not_installable', id)
        }
    })

    test('the platform is the one of the build, and another fails', () => {
        const root = history('platform', [{ id: 'apk', platform: 'android', format: 'apk', signing: 'debug', apk: 'game-debug.apk' }])
        const error = run(root, ['--build', 'apk', '--platform', 'web'])
        assert.equal(error.code, 'arg_not_applicable')
        assert.equal(error.arg, 'platform')
    })
})

describe('macOS', () => {
    test('compiles the default icon for standard and Retina displays', { skip: process.platform !== 'darwin' }, () => {
        const script = join(import.meta.dirname, '../commands/build/macos/icon.sh')
        const source = join(import.meta.dirname, '../templates/base/platforms/macos/icon.png')
        const icon = join(dir, 'AppIcon.icns')
        const iconset = join(dir, 'AppIcon.iconset')
        execFileSync('bash', [script, source, icon])
        execFileSync('iconutil', ['-c', 'iconset', icon, '-o', iconset])
        for (const size of [16, 32, 128, 256, 512]) {
            assert.ok(existsSync(join(iconset, `icon_${size}x${size}.png`)))
            assert.ok(existsSync(join(iconset, `icon_${size}x${size}@2x.png`)))
        }
    })

    test('rejects mobile flags and notarization without a signing identity', () => {
        const root = project('macos-flags', '')
        for (const [command, flag, value] of [
            ['run', '--device', 'Mac'],
            ['build', '--target', 'device'],
            ['build', '--notary-profile', 'profile'],
        ]) {
            const { code, events } = uno([command, 'macos', flag, value], { cwd: root })
            assert.equal(code, 2)
            assert.equal(events.at(-1).code, 'arg_not_applicable')
            assert.equal(events.at(-1).arg, flag.slice(2))
        }
    })

    test('validates the window before fetching the SDK', { skip: process.platform !== 'darwin' }, () => {
        const root = project('macos-window', '')
        writeFileSync(join(root, 'custom.json'), JSON.stringify({ entry: 'src/main.ts', dist: 'dist', window: { width: 0 } }))
        const { code, events } = uno(['build', 'macos', 'debug', '--config', 'custom.json'], { cwd: root })
        assert.equal(code, 1)
        assert.equal(events.at(-1).code, 'invalid_config')
        assert.match(events.at(-1).message, /window.width/)
        assert.deepEqual(listBuilds(root), [])
    })

    test('runs a saved app directly, without the SDK or a device', { skip: process.platform !== 'darwin' }, () => {
        const root = project('macos-run', '')
        const folder = join(root, 'dist/builds/test-macos')
        const app = join(folder, 'Game.app')
        mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
        writeFileSync(join(app, 'Contents/Info.plist'), JSON.stringify({ CFBundleExecutable: 'game' }))
        writeFileSync(join(app, 'Contents/MacOS/game'), '#!/bin/sh\necho "cdp=$UNO_CDP"\n', { mode: 0o755 })
        writeFileSync(join(folder, 'build.json'), JSON.stringify({
            id: 'test-macos', platform: 'macos', status: 'built', app: 'Game.app', zip: 'Game.zip',
        }))
        const [build] = uno(['builds', 'macos'], { cwd: root }).events.at(-1).data.builds
        assert.equal(build.zip, join(folder, 'Game.zip'))
        assert.equal(build.app, app)
        const { code, events } = uno(['run', '--build', build.id], { cwd: root })
        assert.equal(code, 0)
        assert.equal(events.find((event) => event.type === 'log').text, 'cdp=true')
        assert.deepEqual(events.at(-1).data, { platform: 'macos', app, ended: 'closed', logs: 1, errors: 0 })
    })
})

describe('uno run --platform web', () => {
    test('emits the bundle artifact with module breakdown and serves URLs inside a step', () => {
        const root = project('run-web', "import { hi } from 'demo-lib'\nconsole.log(hi())\n")
        mkdirSync(join(root, 'platforms/web'), { recursive: true })
        writeFileSync(join(root, 'platforms/web/index.html'), '<script src="web.js"></script>')
        mkdirSync(join(root, 'node_modules/demo-lib'), { recursive: true })
        writeFileSync(join(root, 'node_modules/demo-lib/package.json'), JSON.stringify({ name: 'demo-lib', main: 'index.js' }))
        writeFileSync(join(root, 'node_modules/demo-lib/index.js'), `export const hi = () => ${JSON.stringify('x'.repeat(2048))}\n`)
        const bin = join(root, 'bin')
        mkdirSync(bin)
        for (const opener of ['open', 'xdg-open']) {
            writeFileSync(join(bin, opener), '#!/bin/sh\nexit 0\n')
            chmodSync(join(bin, opener), 0o755)
        }
        const { code, events } = uno(['run', '--platform', 'web', '--timeout', '0.2'], {
            cwd: root,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        })
        assert.equal(code, 0)
        const bundleStep = events.find((e) => e.type === 'step' && e.title === 'Bundling src/main.ts for web with esbuild')
        const artifact = events.find((e) => e.type === 'artifact' && e.parent === bundleStep.id)
        assert.equal(artifact.file, join(root, 'dist/run/web/web.js'))
        assert.ok(artifact.size > 2048)
        assert.deepEqual(
            artifact.modules.map((mod) => mod.name),
            ['demo-lib', 'app'],
        )
        const serveStep = events.find((e) => e.type === 'step' && e.title === 'Serving dist/run/web')
        const localUrl = events.find((e) => e.type === 'url' && e.kind === 'local')
        assert.equal(localUrl.parent, serveStep.id)
    })
})

describe('uno build --platform web', () => {
    test('bundles and copies the site into a folder of its own of the history, whose site is its result', () => {
        const root = project('site', 'console.log(1)\n')
        const config = JSON.parse(readFileSync(join(root, 'uno.config.json'), 'utf8'))
        writeFileSync(join(root, 'uno.config.json'), JSON.stringify({ ...config, version: '1.2.3' }))
        mkdirSync(join(root, 'platforms/web'), { recursive: true })
        writeFileSync(join(root, 'platforms/web/index.html'), '<script src="web.js"></script>')
        const { code, events } = uno(['build', '--platform', 'web'], { cwd: root })
        assert.equal(code, 0)
        assert.deepEqual(
            events.filter((event) => event.type === 'step' && event.status === 'done').length,
            2,
        )
        const { data } = events.at(-1)
        assert.match(data.id, /^\d{8}-\d{6}-web(-\d+)?$/)
        const folder = join(root, 'dist/builds', data.id)
        assert.deepEqual(data, { id: data.id, platform: 'web', dir: join(folder, 'site'), version: '1.2.3' })
        assert.ok(existsSync(join(folder, 'site/index.html')))
        assert.ok(existsSync(join(folder, 'site/web.js')))
        const manifest = JSON.parse(readFileSync(join(folder, 'build.json'), 'utf8'))
        assert.equal(manifest.status, 'built')
        assert.equal(manifest.dir, 'site')
    })

    test('a build does not replace an earlier one: the history has both, newest first', () => {
        const root = project('history', 'console.log(1)\n')
        mkdirSync(join(root, 'platforms/web'), { recursive: true })
        writeFileSync(join(root, 'platforms/web/index.html'), '<script src="web.js"></script>')
        const first = uno(['build', '--platform', 'web'], { cwd: root }).events.at(-1).data
        const second = uno(['build', '--platform', 'web'], { cwd: root }).events.at(-1).data
        assert.notEqual(first.id, second.id)
        assert.ok(existsSync(first.dir))
        const builds = listBuilds(root)
        assert.deepEqual(
            builds.map((build) => [build.id, build.dir]),
            [
                [second.id, second.dir],
                [first.id, first.dir],
            ],
        )
        assert.ok(builds.every((build) => !Number.isNaN(Date.parse(build.created))))

        // uno builds lists them, and deletes one by its id, with its folder.
        const listed = uno(['builds'], { cwd: root }).events.at(-1).data.builds
        assert.deepEqual(listed.map((build) => build.id), [second.id, first.id])
        const deleted = uno(['builds', '--action', 'delete', '--id', first.id], { cwd: root })
        assert.equal(deleted.code, 0)
        assert.deepEqual(deleted.events.at(-1).data, { id: first.id, folder: join(root, 'dist/builds', first.id) })
        assert.ok(!existsSync(join(root, 'dist/builds', first.id)))
        assert.deepEqual(listBuilds(root).map((build) => build.id), [second.id])
        // Only a build of the history: not one that is not there, nor a path out of it.
        for (const id of [first.id, '..', '../builds']) {
            const missing = uno(['builds', '--action', 'delete', '--id', id], { cwd: root })
            assert.equal(missing.events.at(-1).code, 'not_found', id)
        }
        assert.ok(existsSync(join(root, 'dist/builds', second.id)))
    })

    test('a build that fails before it builds leaves nothing in the history', () => {
        const root = project('broken', 'this is not javascript (\n')
        mkdirSync(join(root, 'platforms/web'), { recursive: true })
        writeFileSync(join(root, 'platforms/web/index.html'), '<script src="web.js"></script>')
        const { code } = uno(['build', '--platform', 'web'], { cwd: root })
        assert.notEqual(code, 0)
        assert.deepEqual(listBuilds(root), [])
        assert.ok(!existsSync(join(root, 'dist/builds')) || readdirSync(join(root, 'dist/builds')).length === 0)
    })

    test('an unsigned iOS build is for no distribution yet: one given does not apply', () => {
        const root = project('unsigned-ios', '')
        const { code, events } = uno(
            ['build', '--platform', 'ios', '--signing', 'unsigned', '--distribution', 'app-store'],
            { cwd: root },
        )
        assert.equal(code, 2)
        assert.equal(events.at(-1).code, 'arg_not_applicable')
        assert.equal(events.at(-1).arg, 'distribution')
    })

    test('without platforms/web is a no_platform error', () => {
        const root = project('no-site', '')
        const { code, events } = uno(['build', '--platform', 'web'], { cwd: root })
        assert.equal(code, 1)
        assert.equal(events.at(-1).code, 'no_platform')
        assert.equal(events.filter((event) => event.type === 'error').length, 1)
    })
})

describe('the iOS builder', () => {
    const BUILDER = join(import.meta.dirname, '../commands/build/ios/build.mjs')

    // Runs the builder as uno build --platform ios does, in the project root.
    function builder(args) {
        const result = spawnSync(process.execPath, [BUILDER, ...args], {
            cwd: dir,
            encoding: 'utf8',
        })
        return { code: result.status, last: JSON.parse(result.stdout.trim().split('\n').at(-1)) }
    }

    test('options that do not go together are a usage error, before anything is built', () => {
        for (const args of [
            ['--target', 'device'],
            ['--target', 'device', '--team', 'T', '--identity', 'I'],
            ['--target', 'simulator', '--team', 'T'],
            ['--target', 'device', '--device', 'D', '--identity', 'I'],
            ['--target', 'device', '--identity', 'I', '--managed'],
            ['--target', 'device', '--team', 'T', '--device', 'D', '--distribution', 'ad-hoc'],
            ['--target', 'device', '--team', 'T', '--profile', 'P'],
            ['--target', 'device', '--unsigned', '--distribution', 'app-store'],
            ['--target', 'device', '--managed', '--device', 'D'],
            ['--distribution', 'ad-hoc'],
            ['--target', 'simulator', '--managed'],
            ['--target', 'simulator', '--certificate', 'C'],
            ['--certificate', 'C'],
            ['--target', 'device', '--identity', 'I', '--certificate', 'C'],
            ['--target', 'device', '--managed', '--certificate-path', 'C.p12'],
        ]) {
            const { code, last } = builder(args)
            assert.equal(code, 2, args.join(' '))
            assert.equal(last.code, 'usage', args.join(' '))
            assert.match(last.hint, /^Usage:/)
        }
    })

    test('a simulator build takes --device, the simulator of uno run', () => {
        const { last } = builder(['--target', 'simulator', '--device', 'D'])
        assert.notEqual(last.code, 'usage')
    })

    test('an unknown target is an invalid_arg error with the targets', () => {
        const { code, last } = builder(['--target', 'tv'])
        assert.equal(code, 2)
        assert.equal(last.code, 'invalid_arg')
        assert.deepEqual(
            last.options.map((option) => option.value),
            ['simulator', 'device'],
        )
    })
})

describe('the Android builder', () => {
    const BUILDER = join(import.meta.dirname, '../commands/build/android/build.mjs')

    function builder(args) {
        const result = spawnSync(process.execPath, [BUILDER, ...args], {
            cwd: dir,
            encoding: 'utf8',
        })
        return { code: result.status, last: JSON.parse(result.stdout.trim().split('\n').at(-1)) }
    }

    test('signing and AAB only go with --release, and --unsigned not with a keystore', () => {
        for (const args of [
            ['--format', 'aab'],
            ['--keystore', 'K'],
            ['--unsigned'],
            ['--release', '--unsigned', '--keystore', 'K'],
        ]) {
            const { code, last } = builder(args)
            assert.equal(code, 2, args.join(' '))
            assert.equal(last.code, 'usage', args.join(' '))
        }
    })

    test('an unknown format is an invalid_arg error with the formats', () => {
        const { code, last } = builder(['--release', '--format', 'zip'])
        assert.equal(code, 2)
        assert.equal(last.code, 'invalid_arg')
        assert.deepEqual(
            last.options.map((option) => option.value),
            ['apk', 'aab'],
        )
    })
})

describe('the build phases of Xcode', () => {
    const XCODE = join(import.meta.dirname, '../commands/build/ios/xcode.mjs')

    test('print for Xcode, with error: for an issue, not NDJSON', () => {
        const result = spawnSync(process.execPath, [XCODE, 'nope'], { encoding: 'utf8' })
        assert.equal(result.status, 2)
        assert.equal(
            result.stdout,
            'error: Usage: node commands/build/ios/xcode.mjs prepare|resources\n',
        )
    })

    test('fail with error: when they do not run in Xcode', () => {
        const env = { ...process.env, SRCROOT: '' }
        const result = spawnSync(process.execPath, [XCODE, 'prepare'], { encoding: 'utf8', env })
        assert.equal(result.status, 1)
        assert.match(result.stdout, /^error: SRCROOT is not set/)
    })
})

describe('uno symbolicate', () => {
    // A source map of one line, whose first column comes from line 7, column 3 of src/game.ts.
    const map = join(dir, 'game.js.map')
    writeFileSync(
        map,
        JSON.stringify({ version: 3, sources: ['src/game.ts'], names: [], mappings: 'AAMEA' }),
    )

    test('maps each line of stdin as an output event, and counts them in the result', () => {
        const { code, events } = uno(['symbolicate', '--sourcemap', map], {
            input: 'Error: boom\n    at play (/app/game.js:1:1)\n',
        })
        assert.equal(code, 0)
        assert.deepEqual(
            events.filter((event) => event.type === 'output').map((event) => event.text),
            ['Error: boom', '    at play (src/game.ts:7:3)'],
        )
        assert.deepEqual(events.at(-1), { type: 'result', data: { sourcemap: map, lines: 2 } })
    })

    test('a file that does not exist is an invalid_arg error', () => {
        const { code, events } = uno(['symbolicate', '--file', 'missing.log', '--sourcemap', map])
        assert.equal(code, 2)
        assert.equal(events.at(-1).arg, 'file')
    })
})

describe('uno doctor', () => {
    test('has the host platform and every check in its result or in its not_ready error', () => {
        const { code, events } = uno(['doctor'])
        const last = events.at(-1)
        const { platform, arch, node, cli, config, checks, ready } = code === 0 ? last.data : last
        assert.ok(code === 0 ? last.type === 'result' : last.code === 'not_ready')
        assert.equal(platform, process.platform)
        assert.equal(arch, process.arch)
        assert.equal(node, process.version)
        assert.match(cli, /^\d+\.\d+\.\d+/)
        assert.equal(config, false)
        const expected = process.platform === 'darwin'
            ? ['android', 'android', 'android', 'ios', 'ios', 'macos', 'macos']
            : ['android', 'android', 'android']
        assert.deepEqual(checks.map((check) => check.platform), expected)
        const platforms = process.platform === 'darwin' ? ['android', 'ios', 'macos'] : ['android']
        assert.deepEqual(ready, platforms.filter((name) =>
            checks.every((check) => check.platform !== name || check.passed),
        ))
    })

    test('a missing SDK keeps the platform, checks and ready platforms in the JSON error', () => {
        const { code, events } = uno(['doctor'], {
            env: { ...process.env, ANDROID_HOME: join(dir, 'missing-sdk'), UNO_OUTPUT: 'ndjson' },
        })
        assert.equal(code, 1)
        const error = events.at(-1)
        assert.equal(error.code, 'not_ready')
        assert.equal(error.platform, process.platform)
        assert.deepEqual(error.checks[0], { platform: 'android', label: 'Android SDK', passed: false })
        assert.equal(error.checks.at(-1).platform, process.platform === 'darwin' ? 'macos' : 'android')
        assert.ok(!error.ready.includes('android'))
    })

    test('skips Apple checks when not running on macOS', async () => {
        const { doctorChecks } = await import('../commands/doctor.js')
        const linux = doctorChecks('linux')
        assert.equal(linux.platform, 'linux')
        assert.deepEqual(linux.checks.map((check) => check.platform), ['android', 'android', 'android'])
        assert.ok(!linux.ready.includes('ios'))
        assert.ok(!linux.failed.includes('ios'))

        const windows = doctorChecks('win32')
        assert.equal(windows.platform, 'win32')
        assert.deepEqual(windows.checks.map((check) => check.platform), ['android', 'android', 'android'])
    })
})

describe('the scripts of publish/ios', () => {
    // Each one with the flags it needs, all of them missing.
    const SCRIPTS = {
        build: ['config'],
        builds: ['p8', 'issuer-id', 'key-id', 'bundle-id'],
        certificate: ['p8', 'issuer-id', 'key-id', 'output'],
        profile: ['p8', 'issuer-id', 'key-id', 'bundle-id', 'p12', 'password', 'output'],
        sign: ['app', 'p12', 'password', 'profile', 'output'],
        status: ['p8', 'issuer-id', 'key-id', 'delivery-id'],
        upload: ['p8', 'issuer-id', 'key-id', 'ipa'],
    }

    for (const [name, flags] of Object.entries(SCRIPTS)) {
        test(`${name} without its flags is a missing_arg error with the usage, in NDJSON`, () => {
            const script = join(import.meta.dirname, `../commands/publish/ios/${name}.mjs`)
            const result = spawnSync(process.execPath, [script], { encoding: 'utf8' })
            assert.equal(result.status, 2)
            assert.equal(result.stderr, '')
            const [event] = result.stdout
                .trim()
                .split('\n')
                .map((line) => JSON.parse(line))
            assert.equal(event.type, 'error')
            assert.equal(event.code, 'missing_arg')
            assert.equal(event.arg, flags[0])
            assert.match(event.hint, new RegExp(`^Usage: node commands/publish/ios/${name}.mjs`))
        })
    }
})
