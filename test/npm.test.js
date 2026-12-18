import { test } from 'node:test'
import assert from 'node:assert/strict'
import { npmCommand } from '../lib/npm.js'

for (const args of [
    ['view', '@uno.build/ui', 'peerDependencies', '--json'],
    ['install', '@uno.build/runtime', '@uno.build/ui'],
]) {
    test(`npm ${args[0]} runs the Windows batch file through cmd.exe`, () => {
        assert.deepEqual(npmCommand(args, 'win32'), ['cmd.exe', ['/d', '/c', 'npm.cmd', ...args]])
    })

    test(`npm ${args[0]} runs directly on Unix`, () => {
        for (const platform of ['darwin', 'linux']) {
            assert.deepEqual(npmCommand(args, platform), ['npm', args])
        }
    })
}
