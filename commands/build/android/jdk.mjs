import { existsSync } from 'node:fs'
import path from 'node:path'

// Keep an explicit JAVA_HOME authoritative. Otherwise prefer the user's PATH
// when it supplies both tools, then try Android Studio's bundled JDK.
export function windowsJdk(env, exists = existsSync) {
    const { join, isAbsolute } = path.win32
    const tools = ['java.exe', 'jar.exe']
    const complete = (home) => tools.every((tool) => exists(join(home, 'bin', tool)))
    if (env.JAVA_HOME) {
        const home = env.JAVA_HOME.replace(/^"(.*)"$/, '$1')
        return { home, available: complete(home) }
    }
    const dirs = (env.PATH ?? '').split(';').map((dir) => dir.replace(/^"(.*)"$/, '$1'))
    if (tools.every((tool) => dirs.some((dir) => isAbsolute(dir) && exists(join(dir, tool))))) {
        return { available: true }
    }
    for (const root of [env.ProgramW6432, env.ProgramFiles]) {
        if (!root) continue
        const home = join(root, 'Android', 'Android Studio', 'jbr')
        if (complete(home)) return { home, available: true }
    }
    return { available: false }
}

export const jdk = process.platform === 'win32'
    ? windowsJdk(process.env)
    : { home: process.env.JAVA_HOME }

export function jdkTool(name) {
    if (!jdk.home) return name
    return path.join(jdk.home, 'bin', process.platform === 'win32' ? `${name}.exe` : name)
}
