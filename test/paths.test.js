import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadsFolder, droppedPath, registryDownloads, xdgDownloads } from '../tui/lib/paths.js'
import { canPickFile, pickCommands, pickFileScript, windowsPickScript } from '../tui/lib/picker.js'

test('a dropped path loses the quotes and escapes of the terminal', () => {
    assert.equal(
        droppedPath('/Users/me/My\\ Certs/dist\\(1\\).p12 '),
        '/Users/me/My Certs/dist(1).p12',
    )
    assert.equal(droppedPath("'/Users/me/My Certs/dist.p12'"), '/Users/me/My Certs/dist.p12')
    assert.equal(droppedPath("'/Users/me/it'\\''s.p12'"), "/Users/me/it's.p12")
    assert.equal(droppedPath('"/Users/me/My Certs/a\\"b.p12"'), '/Users/me/My Certs/a"b.p12')
    assert.equal(droppedPath('file:///Users/me/My%20Certs/dist.p12'), '/Users/me/My Certs/dist.p12')
})

test('a typed path stays as it is, with ~ expanded', () => {
    assert.equal(droppedPath(' secret/dist.p12 '), 'secret/dist.p12')
    assert.equal(droppedPath('~/dist.p12'), `${homedir()}/dist.p12`)
    assert.equal(droppedPath(''), '')
})

test('the file chooser opens with its title and folder quoted for AppleScript', () => {
    assert.equal(pickFileScript(), 'POSIX path of (choose file)')
    assert.equal(
        pickFileScript({ prompt: 'Which "key"?', folder: '/Users/me/My \\ Game' }),
        'POSIX path of (choose file with prompt "Which \\"key\\"?" default location (POSIX file "/Users/me/My \\\\ Game"))',
    )
    assert.equal(pickFileScript({ directory: true }), 'POSIX path of (choose folder)')
})

test('a path of Windows keeps its backslashes, and loses only its quotes', () => {
    assert.equal(droppedPath('C:\\Users\\me\\Downloads', 'win32'), 'C:\\Users\\me\\Downloads')
    assert.equal(droppedPath(' "C:\\Users\\me\\My Certs\\dist.p12" ', 'win32'), 'C:\\Users\\me\\My Certs\\dist.p12')
    assert.equal(droppedPath('~\\Downloads', 'win32'), `${homedir()}\\Downloads`)
    assert.equal(droppedPath('file:///C:/My%20Certs/dist.p12', 'win32'), 'C:\\My Certs\\dist.p12')
})

test('the downloads of Linux are the ones of the desktop, in its language, and of Windows the ones of the registry', () => {
    const home = '/home/me'
    assert.equal(xdgDownloads('# XDG_DOWNLOAD_DIR="$HOME/Old"\nXDG_DOWNLOAD_DIR="$HOME/Descargas"\n', home), '/home/me/Descargas')
    assert.equal(xdgDownloads('XDG_DOWNLOAD_DIR="/data/downloads/"', home), '/data/downloads')
    assert.equal(xdgDownloads('XDG_DOWNLOAD_DIR="$HOME/"', home), undefined)
    assert.equal(xdgDownloads('XDG_DESKTOP_DIR="$HOME/Escritorio"', home), undefined)

    const reg = (value) =>
        `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders\r\n    {374DE290-123F-4565-9164-39C4925E467B}    REG_EXPAND_SZ    ${value}\r\n\r\n`
    assert.equal(registryDownloads(reg('%USERPROFILE%\\Downloads'), { UserProfile: 'C:\\Users\\me' }), 'C:\\Users\\me\\Downloads')
    assert.equal(registryDownloads(reg('D:\\Descargas'), {}), 'D:\\Descargas')
    assert.equal(registryDownloads('ERROR: The system was unable to find the specified registry key or value.', {}), undefined)
})

test('the downloads folder is the one of the desktop when it is there, or else the home', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'uno-downloads-')))
    try {
        mkdirSync(join(home, '.config'))
        writeFileSync(join(home, '.config/user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Descargas"\n')
        assert.equal(downloadsFolder({ platform: 'linux', env: {}, home }), home)
        mkdirSync(join(home, 'Descargas'))
        assert.equal(downloadsFolder({ platform: 'linux', env: {}, home }), join(home, 'Descargas'))
        assert.equal(downloadsFolder({ platform: 'darwin', env: {}, home }), home)
        mkdirSync(join(home, 'Downloads'))
        assert.equal(downloadsFolder({ platform: 'darwin', env: {}, home }), join(home, 'Downloads'))
    } finally {
        rmSync(home, { recursive: true, force: true })
    }
})

test('the chooser of each system asks for a folder or a file, opened where it is told', () => {
    const asked = { prompt: "Where's it?", folder: '/home/me/Descargas', directory: true }
    assert.deepEqual(pickCommands(asked, 'darwin'), [{ command: 'osascript', args: ['-e', pickFileScript(asked)] }])
    const [linux, kde] = pickCommands(asked, 'linux')
    assert.deepEqual(linux, {
        command: 'zenity',
        args: ['--file-selection', '--directory', "--title=Where's it?", '--filename=/home/me/Descargas/'],
    })
    assert.deepEqual(kde, { command: 'kdialog', args: ['--getexistingdirectory', '/home/me/Descargas', '--title', "Where's it?"] })
    assert.deepEqual(pickCommands({}, 'linux')[0].args, ['--file-selection'])

    const [windows] = pickCommands({ ...asked, folder: 'C:\\Users\\me' }, 'win32')
    assert.equal(windows.command, 'powershell.exe')
    assert.deepEqual(windows.args.slice(0, 3), ['-NoProfile', '-STA', '-Command'])
    const script = windows.args[3]
    assert.match(script, /FolderBrowserDialog/)
    assert.match(script, /\$dialog\.Description = 'Where''s it\?'/)
    assert.match(script, /\$dialog\.SelectedPath = 'C:\\Users\\me'/)
    assert.match(windowsPickScript({ prompt: 'Which?' }), /OpenFileDialog.*\$dialog\.Title = 'Which\?'.*\$dialog\.FileName/)
})

test('the chooser opens only from the desktop, and on Linux with zenity or kdialog', () => {
    assert.equal(canPickFile({ platform: 'darwin', env: {} }), true)
    assert.equal(canPickFile({ platform: 'win32', env: {} }), true)
    assert.equal(canPickFile({ platform: 'darwin', env: { SSH_CONNECTION: '1 2 3 4' } }), false)
    const bin = realpathSync(mkdtempSync(join(tmpdir(), 'uno-bin-')))
    try {
        assert.equal(canPickFile({ platform: 'linux', env: { DISPLAY: ':0', PATH: bin } }), false)
        writeFileSync(join(bin, 'kdialog'), '#!/bin/sh\n')
        chmodSync(join(bin, 'kdialog'), 0o755)
        assert.equal(canPickFile({ platform: 'linux', env: { DISPLAY: ':0', PATH: bin } }), true)
        assert.equal(canPickFile({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0', PATH: bin } }), true)
        assert.equal(canPickFile({ platform: 'linux', env: { PATH: bin } }), false)
    } finally {
        rmSync(bin, { recursive: true, force: true })
    }
})
