// What uno knows of the Android project of a project, platforms/android, without Gradle.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

// The signed .aab that uno build makes of the project of a root, the one that goes to Google Play:
// <dist>/build/android/<name>.aab, the name being rootProject.name of its Gradle project, which
// names the build (see commands/build/android/build.mjs); undefined when either cannot be read. The
// other kinds of builds have its name too, like <name>-unsigned.aab.
export function projectAab(root = process.cwd()) {
    let dist
    try {
        dist = JSON.parse(readFileSync(path.join(root, 'uno.config.json'), 'utf8')).dist
    } catch {}
    const settings_path = path.join(root, 'platforms/android/settings.gradle')
    if (typeof dist !== 'string' || !existsSync(settings_path)) return undefined
    const name = readFileSync(settings_path, 'utf8').match(/^\s*rootProject\.name\s*=\s*['"]([^'"]+)['"]/m)?.[1]
    return name && path.join(root, dist, 'build/android', `${name}.aab`)
}
