import { test } from 'node:test'
import assert from 'node:assert/strict'
import { windowsJdk } from '../commands/build/android/jdk.mjs'

const ProgramFiles = 'C:\\Program Files'
const studio = ProgramFiles + '\\Android\\Android Studio\\jbr'
const custom = 'D:\\Java SDK'
const tools = (home) => [home + '\\bin\\java.exe', home + '\\bin\\jar.exe']
const installed = (...files) => (file) => files.includes(file)

test('an explicit JAVA_HOME takes precedence, including one with quotes', () => {
    const env = { ProgramFiles, JAVA_HOME: `"${custom}"` }
    assert.deepEqual(windowsJdk(env, installed(...tools(custom), ...tools(studio))), {
        home: custom, available: true,
    })
    assert.deepEqual(windowsJdk(env, installed(...tools(studio))), {
        home: custom, available: false,
    })
})

test('Windows uses a working PATH before Android Studio', () => {
    const env = { ProgramFiles, PATH: `C:\\Windows;"${custom}\\bin"` }
    assert.deepEqual(windowsJdk(env, installed(...tools(custom), ...tools(studio))), {
        available: true,
    })
})

test('Android Studio supplies both tools when PATH has only java or is missing', () => {
    const exists = installed(tools(custom)[0], ...tools(studio))
    for (const PATH of [undefined, custom + '\\bin']) {
        assert.deepEqual(windowsJdk({ ProgramFiles, PATH }, exists), {
            home: studio, available: true,
        })
    }
})

test('a bundled Java without jar cannot extract the Android runtime', () => {
    assert.deepEqual(windowsJdk({ ProgramFiles }, installed(tools(studio)[0])), {
        available: false,
    })
})
