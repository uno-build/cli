// The build number, which the stores take once for each upload: buildNumber of uno.config.json,
// or --build-number of uno build.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFlags, resolveArgs } from '../lib/args.js'
import { buildNumberOf, checkBuildNumber } from '../lib/build-number.js'
import { ARGS } from '../commands/build/args.mjs'
import { loadUnoConfig } from '../commands/bundle/config.mjs'

const dirs = []
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const CONFIG = { entry: 'src/main.ts', dist: 'dist/' }

// A project with the uno.config.json given, and the app/build.gradle given for Android.
function project(config, build_gradle) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'uno-build-number-')))
    dirs.push(root)
    writeFileSync(join(root, 'uno.config.json'), JSON.stringify({ ...CONFIG, ...config }))
    if (build_gradle !== undefined) {
        mkdirSync(join(root, 'platforms/android/app'), { recursive: true })
        writeFileSync(join(root, 'platforms/android/app/build.gradle'), build_gradle)
    }
    return root
}

test('a build number is a whole number from 1 to the greatest versionCode', () => {
    for (const value of ['1', '42', '2100000000', 1, 2100000000]) {
        assert.equal(checkBuildNumber(value), true, String(value))
    }
    for (const value of ['0', '-1', '1.5', '01', 'abc', '', '2100000001', 0, 1.5, 2100000001]) {
        assert.match(String(checkBuildNumber(value)), /^The build number/, String(value))
    }
})

test('the flag overrides buildNumber of uno.config.json', () => {
    assert.equal(buildNumberOf({ buildNumber: 7 }, '8'), 8)
    assert.equal(buildNumberOf({ buildNumber: 7 }, undefined), 7)
    assert.equal(buildNumberOf({}, undefined), undefined)
})

test('uno.config.json takes buildNumber as a number only', () => {
    assert.equal(loadUnoConfig(project({ buildNumber: 3 })).buildNumber, 3)
    for (const buildNumber of ['3', 0, 1.5]) {
        assert.throws(
            () => loadUnoConfig(project({ buildNumber })),
            (error) => error.code === 'invalid_config',
            JSON.stringify(buildNumber),
        )
    }
})

describe('--build-number of uno build', () => {
    const resolve = (argv) => resolveArgs(ARGS, parseFlags(ARGS, { argv }))

    test('is buildNumber of the config by default, so the TUI passes it', () => {
        const config = join(project({ buildNumber: 12 }), 'uno.config.json')
        const args = resolve(['--platform', 'android', '--config', config])
        assert.equal(args['build-number'], '12')
    })

    test('is empty without one in the config, and left out of the flags', () => {
        const config = join(project({}), 'uno.config.json')
        const args = resolve(['--platform', 'android', '--config', config])
        assert.equal(args['build-number'], '')
    })

    test('overrides the config, and does not go with a web build', () => {
        const config = join(project({ buildNumber: 12 }), 'uno.config.json')
        const argv = ['--platform', 'android', '--config', config, '--build-number', '13']
        assert.equal(resolve(argv)['build-number'], '13')
        assert.throws(
            () => resolve(['--platform', 'web', '--config', config, '--build-number', '13']),
            (error) => error.code === 'arg_not_applicable',
        )
        assert.throws(
            () => resolve([...argv.slice(0, 4), '--build-number', '0']),
            (error) => error.code === 'invalid_arg',
        )
    })
})

describe('the Android builder', () => {
    const BUILDER = join(import.meta.dirname, '../commands/build/android/build.mjs')
    function builder(cwd, args) {
        const result = spawnSync(process.execPath, [BUILDER, ...args], { cwd, encoding: 'utf8' })
        return { code: result.status, last: JSON.parse(result.stdout.trim().split('\n').at(-1)) }
    }

    test('fails on an invalid --build-number', () => {
        const { code, last } = builder(project({}, ''), ['--build-number', 'x'])
        assert.equal(code, 2)
        assert.equal(last.code, 'invalid_arg')
        assert.equal(last.arg, 'build-number')
    })

    test('fails with a build.gradle that does not take the build number, before Gradle', () => {
        const { code, last } = builder(project({ buildNumber: 5 }, 'versionCode = 1\n'), [])
        assert.equal(code, 1)
        assert.equal(last.code, 'outdated_project')
        assert.match(last.hint, /uno\.buildNumber/)
    })
})
