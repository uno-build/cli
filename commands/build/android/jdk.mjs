// The JDK of the Android tools: the one that runs Gradle, and has the jar, keytool and jarsigner that uno runs. It is
// the first of JAVA_HOME, the PATH, Android Studio and the folders where installers put theirs that has the tools and a
// version that Gradle takes: each Gradle runs only on the JDKs that were out when it was released.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

// The Android Gradle plugin needs it.
const MIN_JDK = 17

// The first Gradle that runs on each JDK, from https://docs.gradle.org/current/userguide/compatibility.html, and the
// last Gradle it was checked with: a later one may take JDKs that are not here.
const GRADLE_OF_JDK = { 18: '7.5', 19: '7.6', 20: '8.3', 21: '8.5', 22: '8.8', 23: '8.10', 24: '8.14', 25: '9.1', 26: '9.4', 27: '9.8' }
const LAST_GRADLE = '9.9'

const WRAPPER = 'platforms/android/gradle/wrapper/gradle-wrapper.properties'
const TEMPLATE = path.join(import.meta.dirname, '../../../templates/base')

function atLeast(version, other) {
    const [major, minor = 0] = version.split('.').map(Number)
    const [other_major, other_minor] = other.split('.').map(Number)
    return major > other_major || (major === other_major && minor >= other_minor)
}

// The newest JDK that a Gradle runs on, or Infinity when it is not known.
export function newestJdk(gradle) {
    if (!gradle || (atLeast(gradle, LAST_GRADLE) && !atLeast(LAST_GRADLE, gradle))) return Infinity
    const versions = Object.keys(GRADLE_OF_JDK).filter((jdk) => atLeast(gradle, GRADLE_OF_JDK[jdk]))
    return Math.max(MIN_JDK, ...versions.map(Number))
}

// The version of the Gradle of the project in root, or of the template outside of one.
export function gradleVersion(root = process.cwd()) {
    const file = [root, TEMPLATE].map((dir) => path.join(dir, WRAPPER)).find(existsSync)
    return file && readFileSync(file, 'utf8').match(/gradle-(\d+\.\d+(?:\.\d+)?)/)?.[1]
}

// The home and the version of a java, which it says itself: the one of the PATH may be a link or a launcher, and it is
// asked without JAVA_HOME, which the launcher of macOS follows.
function probeJava(java) {
    const { JAVA_HOME: _, ...env } = process.env
    const { stderr } = spawnSync(java, ['-XshowSettings:properties', '-version'], { encoding: 'utf8', env })
    const property = (name) => stderr?.match(new RegExp(`^\\s*${name} = (.+?)\\s*$`, 'm'))?.[1]
    const version = property('java\\.specification\\.version')
    return version && { home: property('java\\.home'), version: Number(version.replace(/^1\./, '')) }
}

function listDir(dir) {
    try {
        return readdirSync(dir)
    } catch {
        return []
    }
}

// Where the JDKs are besides JAVA_HOME and the PATH, Android Studio's first.
function installedHomes({ platform, env, home, list }) {
    const { join } = platform === 'win32' ? path.win32 : path.posix
    const inside = (dir, ...rest) => list(dir).map((name) => join(dir, name, ...rest))
    if (platform === 'win32') {
        const programs = [...new Set([env.ProgramW6432, env.ProgramFiles].filter(Boolean))]
        const vendors = ['Eclipse Adoptium', 'Java', 'Microsoft', 'Zulu', 'Amazon Corretto', 'BellSoft']
        return [
            ...programs.map((dir) => join(dir, 'Android', 'Android Studio', 'jbr')),
            ...programs.flatMap((dir) => vendors.flatMap((vendor) => inside(join(dir, vendor)))),
        ]
    }
    if (platform === 'darwin') {
        return [
            '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
            ...[join(home, 'Library/Java/JavaVirtualMachines'), '/Library/Java/JavaVirtualMachines'].flatMap(
                (dir) => inside(dir, 'Contents/Home'),
            ),
        ]
    }
    return ['/opt/android-studio/jbr', join(home, 'android-studio/jbr'), ...inside('/usr/lib/jvm')]
}

// Finds the JDK, as { home, version }, both undefined when there is none, with the newest one that Gradle takes, and as
// rejected the ones of JAVA_HOME and the PATH that do not serve, as { source, home, version }, without the version when
// JAVA_HOME has no JDK. The system is given for the tests.
export function findJdk(gradle, system = {}) {
    const {
        platform = process.platform,
        env = process.env,
        home: user_home = homedir(),
        exists = existsSync,
        list = listDir,
        probe = probeJava,
    } = system
    const { join } = platform === 'win32' ? path.win32 : path.posix
    const newest = newestJdk(gradle)
    const rejected = []
    const tool = (home, name) => join(home, 'bin', platform === 'win32' ? `${name}.exe` : name)
    const complete = (home) => ['java', 'jar'].every((name) => exists(tool(home, name)))
    const takes = ({ version }) => version >= MIN_JDK && version <= newest

    const java_home = env.JAVA_HOME?.replace(/^"(.*)"$/, '$1')
    if (java_home) {
        const found = complete(java_home) ? probe(tool(java_home, 'java')) : undefined
        const jdk = { home: java_home, version: found?.version }
        if (found && takes(jdk)) return { ...jdk, newest, rejected }
        rejected.push({ source: 'JAVA_HOME', ...jdk })
    }
    // The java of the PATH may be of a JRE, without jar.
    const in_path = probe('java')
    if (in_path?.home && complete(in_path.home)) {
        if (takes(in_path)) return { ...in_path, newest, rejected }
        rejected.push({ source: 'PATH', ...in_path })
    }
    for (const home of installedHomes({ platform, env, home: user_home, list })) {
        const found = complete(home) ? probe(tool(home, 'java')) : undefined
        if (found && takes(found)) return { home, version: found.version, newest, rejected }
    }
    return { home: undefined, version: undefined, newest, rejected }
}

// The JDKs that Gradle takes, in words.
export function jdkRange(newest) {
    return newest === Infinity ? `${MIN_JDK} or newer` : `${MIN_JDK} to ${newest}`
}

// Why a JDK of rejected does not serve, in words.
export function rejection({ source, home, version }, newest, gradle) {
    if (version === undefined) return `JAVA_HOME has no JDK (${home})`
    return `The JDK of ${source} is ${version}, and Gradle ${gradle ?? 'of the project'} takes ${jdkRange(newest)}`
}

let found
// The JDK of the project of the working directory, found once.
export function projectJdk() {
    if (!found) {
        const gradle = gradleVersion()
        found = { ...findJdk(gradle), gradle }
    }
    return found
}

// The path of a tool of the JDK. The tools that do not run Gradle, such as keytool, work with other versions too.
export function jdkTool(name) {
    const { home, rejected } = projectJdk()
    const jdk = home ?? rejected.find(({ version }) => version !== undefined)?.home
    if (!jdk) return name
    return path.join(jdk, 'bin', process.platform === 'win32' ? `${name}.exe` : name)
}
