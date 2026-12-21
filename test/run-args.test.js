// The platform that uno run takes from the device given, with the devices of the test in place of the connected ones.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveArgs } from '../lib/args.js'
import { ARGS, setDevices } from '../commands/run/args.mjs'

setDevices('android', [
    { udid: 'Pixel_4', name: 'Pixel_4', kind: 'emulator', os: '', booted: false },
    { udid: 'ZY32M7LFFF', name: 'moto e15', kind: 'device', os: '14', booted: true },
])
setDevices('ios', [{ udid: 'A-1', name: 'iPhone 16 Pro', kind: 'simulator', os: '26.5', booted: false, type: 'iPhone' }])

const dir = mkdtempSync(join(tmpdir(), 'uno-run-args-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const config = join(dir, 'uno.config.json')
writeFileSync(config, '{}')

const platform = (given) => resolveArgs(ARGS, { given: { config, ...given } }).platform

test('the platform is the one of the device, by its id or its name', () => {
    assert.equal(platform({ device: 'ZY32M7LFFF' }), 'android')
    assert.equal(platform({ device: 'moto e15' }), 'android')
    assert.equal(platform({ device: 'A-1' }), 'ios')
    assert.equal(platform({ device: 'iPhone 16 Pro' }), 'ios')
})

test('without a device it is the web', () => {
    assert.equal(platform({}), 'web')
})

test('a device that is not there fails with the ones of both platforms', () => {
    assert.throws(() => platform({ device: 'gone' }), (error) => {
        assert.equal(error.code, 'invalid_arg')
        assert.equal(error.details.arg, 'device')
        assert.deepEqual(error.details.options.map(({ value }) => value), ['Pixel_4', 'ZY32M7LFFF', 'A-1'])
        return true
    })
})

test('the platform given goes first: the device has to be of it', () => {
    assert.throws(() => platform({ platform: 'ios', device: 'ZY32M7LFFF' }), /Invalid device/)
    assert.throws(() => platform({ platform: 'web', device: 'ZY32M7LFFF' }), /--device does not apply/)
})
