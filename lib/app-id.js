// The app id of a project: the bundle id of iOS, PRODUCT_BUNDLE_IDENTIFIER of its Xcode project,
// and the application id of Android, applicationId of its app/build.gradle, which are the same.
// It is where those files say, not in uno.config.json, so that Xcode and Android Studio show it
// too. uno create gives a provisional one, uno.build.<title>, which runs on simulators, emulators
// and Android devices but is not taken anywhere: what takes an app id for good fails with
// no_app_id while it is that one (see requireAppId), until "uno app-id --set" gives the real one.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { projectBundleId } from './apple.js'
import { projectPackageName } from './google.js'
import { fail } from './output.js'
import { slug } from './text.js'

// Lowercase segments of letters and digits, each starting with a letter, which both stores take:
// Android allows no hyphens, nor a segment that starts with a digit.
export const APP_ID_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/

// What the provisional app ids start with, which no real one does.
export const PROVISIONAL_PREFIX = 'uno.build.'

// The provisional app id of a title: "Space Race" → uno.build.spacerace, "2048" → uno.build.app2048.
export function provisionalAppId(title) {
    const name = slug(title).replaceAll('-', '')
    return `${PROVISIONAL_PREFIX}${/^[a-z]/.test(name) ? name : `app${name}`}`
}

export function isProvisional(id) {
    return typeof id === 'string' && id.startsWith(PROVISIONAL_PREFIX)
}

// Fails with no_app_id while the app id is the provisional one of uno create: Apple and Google
// take an app id for good, for its team or its account, and in all of their stores no other one
// can have it.
export function requireAppId(id, what = 'This') {
    if (!isProvisional(id)) return
    fail(`${what} needs the app id of the project, which is still the provisional ${id}.`, {
        code: 'no_app_id',
        appId: id,
        hint: 'Set it with uno app-id --set <id>, like com.example.mygame. Once the app is in the App Store or Google Play, it cannot change.',
    })
}

const PBXPROJ = 'platforms/ios/App.xcodeproj/project.pbxproj'
const GRADLE = 'platforms/android/app/build.gradle'

// The app id of a project as each platform has it: { ios, android }, undefined for a platform
// without its project.
export function projectAppIds(root = process.cwd()) {
    return { ios: projectBundleId(root), android: projectPackageName(root) }
}

// Writes an app id into the Xcode project and the Android project of a root, the ones there are.
// Returns the platforms written.
export function writeAppId(root, id) {
    const written = []
    const pbxproj = path.join(root, PBXPROJ)
    if (existsSync(pbxproj)) {
        const text = readFileSync(pbxproj, 'utf8').replace(
            /PRODUCT_BUNDLE_IDENTIFIER = "?([^";]+)"?;/g,
            (whole, value) => (value.includes('$(') ? whole : `PRODUCT_BUNDLE_IDENTIFIER = "${id}";`),
        )
        writeFileSync(pbxproj, text)
        written.push('ios')
    }
    const gradle = path.join(root, GRADLE)
    if (existsSync(gradle)) {
        const text = readFileSync(gradle, 'utf8').replace(
            /^(\s*applicationId\s*=?\s*)["'][^"'$]+["']/m,
            `$1'${id}'`,
        )
        writeFileSync(gradle, text)
        written.push('android')
    }
    return written
}
