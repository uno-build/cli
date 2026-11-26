// The build number of an app: CFBundleVersion on iOS and versionCode on Android. The App Store and
// Google Play take each one once for an app, so each upload needs a greater one, whatever its
// version, which is the one people see. It is buildNumber of uno.config.json, which is where it is
// changed, or --build-number of uno build, for CI, which may count its own. A whole number from 1
// to 2100000000, the greatest versionCode Google Play takes.
export const MAX_BUILD_NUMBER = 2_100_000_000

// Returns true, or an error message: for a flag, which is a string, or for uno.config.json, which
// takes a number.
export function checkBuildNumber(value) {
    const valid =
        (typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value)) || Number.isInteger(value)
    return valid && Number(value) >= 1 && Number(value) <= MAX_BUILD_NUMBER
        ? true
        : `The build number must be a whole number from 1 to ${MAX_BUILD_NUMBER}: ${value}`
}

// The build number of a build: the one of --build-number, else buildNumber of uno.config.json, or
// undefined without either, when the app keeps the one of its native project.
export function buildNumberOf(uno_config, flag) {
    if (flag) return Number(flag)
    return uno_config.buildNumber
}
