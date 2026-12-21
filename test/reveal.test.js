// The link of the file of a build, which shows it in the file manager of the system.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { canReveal, revealCommands } from '../tui/lib/reveal.js'

describe('canReveal', () => {
    test('on macOS and Windows, and on Linux with a graphical session', () => {
        assert.equal(canReveal({ platform: 'darwin', env: {} }), true)
        assert.equal(canReveal({ platform: 'win32', env: {} }), true)
        assert.equal(canReveal({ platform: 'linux', env: { DISPLAY: ':0' } }), true)
        assert.equal(canReveal({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }), true)
        assert.equal(canReveal({ platform: 'linux', env: {} }), false)
    })

    test('never over SSH, where there is no desktop to show it on', () => {
        assert.equal(canReveal({ platform: 'darwin', env: { SSH_CONNECTION: '10.0.0.2 22 10.0.0.1 22' } }), false)
        assert.equal(canReveal({ platform: 'linux', env: { DISPLAY: ':0', SSH_TTY: '/dev/pts/1' } }), false)
    })
})

describe('revealCommands', () => {
    test('the Finder selects it on macOS', () => {
        assert.deepEqual(revealCommands('/Users/me/game/dist/My Game.ipa', 'darwin'), [
            { command: 'open', args: ['-R', '/Users/me/game/dist/My Game.ipa'] },
        ])
    })

    test('Explorer selects it on Windows, with the path in quotes, as Explorer takes it', () => {
        assert.deepEqual(revealCommands('C:\\game\\dist\\My Game.apk', 'win32'), [
            { command: 'explorer.exe', args: ['/select,"C:\\game\\dist\\My Game.apk"'], options: { windowsVerbatimArguments: true } },
        ])
    })

    test('on Linux, the file manager of D-Bus selects it, or else xdg-open opens its folder', () => {
        const [dbus, xdg] = revealCommands('/home/me/game/dist/My Game.aab', 'linux')
        assert.equal(dbus.command, 'dbus-send')
        assert.ok(dbus.args.includes('org.freedesktop.FileManager1.ShowItems'))
        assert.ok(dbus.args.includes('array:string:file:///home/me/game/dist/My%20Game.aab'))
        assert.deepEqual(xdg, { command: 'xdg-open', args: ['/home/me/game/dist'] })
    })
})
