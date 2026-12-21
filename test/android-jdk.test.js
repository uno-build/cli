import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findJdk, gradleVersion, newestJdk, rejection } from '../commands/build/android/jdk.mjs'

const ProgramFiles = 'C:\\Program Files'
const studio = ProgramFiles + '\\Android\\Android Studio\\jbr'
const adoptium = ProgramFiles + '\\Eclipse Adoptium\\jdk-17'
const custom = 'D:\\Java SDK'

// A Windows with the JDKs given, as { home: version }, and the home of the one in the PATH.
function windows(jdks, { JAVA_HOME, inPath, jre } = {}) {
    const homeOf = (file) => Object.keys(jdks).find((home) => file.startsWith(`${home}\\bin\\`))
    return {
        platform: 'win32',
        env: { ProgramFiles, JAVA_HOME },
        home: 'C:\\Users\\me',
        exists: (file) => Boolean(homeOf(file)) && !(homeOf(file) === jre && file.endsWith('jar.exe')),
        list: (dir) =>
            Object.keys(jdks)
                .filter((home) => home.startsWith(`${dir}\\`))
                .map((home) => home.slice(dir.length + 1)),
        probe: (java) => {
            const home = java === 'java' ? inPath : homeOf(java)
            return home && { home, version: jdks[home] }
        },
    }
}

test('the newest JDK is the one of the Gradle, without a limit for one not known yet', () => {
    assert.equal(newestJdk('8.14.3'), 24)
    assert.equal(newestJdk('8.2'), 19)
    assert.equal(newestJdk('9.0.0'), 24)
    assert.equal(newestJdk('9.1.0'), 25)
    assert.equal(newestJdk('9.9.4'), 27)
    assert.equal(newestJdk('9.10'), Infinity)
    assert.equal(newestJdk(undefined), Infinity)
})

test('outside of a project, the Gradle is the one of the template', () => {
    assert.match(gradleVersion('/nowhere'), /^\d+\.\d+/)
})

test('JAVA_HOME goes first, including one with quotes, and then the PATH', () => {
    const jdks = { [custom]: 21, [adoptium]: 17, [studio]: 21 }
    const both = findJdk('8.14.3', windows(jdks, { JAVA_HOME: `"${custom}"`, inPath: adoptium }))
    assert.deepEqual(both, { home: custom, version: 21, newest: 24, rejected: [] })
    assert.equal(findJdk('8.14.3', windows(jdks, { inPath: adoptium })).home, adoptium)
})

test('a JDK too new or too old gives way to one that Gradle takes, and is in rejected', () => {
    for (const version of [25, 11]) {
        const jdks = { [custom]: version, [studio]: 21 }
        const jdk = findJdk('8.14.3', windows(jdks, { JAVA_HOME: custom, inPath: custom }))
        assert.equal(jdk.home, studio)
        assert.deepEqual(jdk.rejected.map(({ source }) => source), ['JAVA_HOME', 'PATH'])
        assert.equal(
            rejection(jdk.rejected[0], jdk.newest, '8.14.3'),
            `The JDK of JAVA_HOME is ${version}, and Gradle 8.14.3 takes 17 to 24`,
        )
    }
    assert.equal(findJdk('9.9.4', windows({ [custom]: 25, [studio]: 21 }, { JAVA_HOME: custom })).home, custom)
})

test('a JAVA_HOME without a JDK gives way too', () => {
    const jdk = findJdk('9.9.4', windows({ [adoptium]: 17 }, { JAVA_HOME: 'D:\\gone' }))
    assert.equal(jdk.home, adoptium)
    assert.deepEqual(jdk.rejected, [{ source: 'JAVA_HOME', home: 'D:\\gone', version: undefined }])
})

test('a java without jar in the PATH is not a JDK', () => {
    const jdk = findJdk('9.9.4', windows({ [custom]: 21, [studio]: 21 }, { inPath: custom, jre: custom }))
    assert.equal(jdk.home, studio)
    assert.deepEqual(jdk.rejected, [])
})

test('there is no JDK when none serves', () => {
    const jdk = findJdk('8.14.3', windows({ [studio]: 25 }))
    assert.equal(jdk.home, undefined)
})
