// Uploads a build to the store of its platform: an .ipa of iOS to App Store Connect, for TestFlight and the App Store,
// with the team key that uno keeps for its team, or an .aab of Android to internal testing in Google Play, with the key
// of a Google service account that uno keeps (see uno credentials); or lists the builds the store has of an app.
// "uno submit --help" lists the options, generated from ARGS.
//
// Usage: uno submit --platform ios [--action upload] [--file <App.ipa>] [--issuer-id <id>] [--wait]
//        uno submit --platform ios --action list [--bundle-id <id>] [--issuer-id <id>]
//        uno submit --platform android [--action upload] [--file <app>.aab] [--package <name>]
//                   [--service-account <email>]
//        uno submit --platform android --action list [--package <name>] [--service-account <email>]
//
// The .ipa is, by default, the one uno build makes of the project of the folder for a device; it has to be signed for
// the App Store, of an app that App Store Connect has, made once on its website, and with a build number that the app
// does not have for its version. It runs the scripts of publish/ios, which a server runs as they are (see
// submit/ios.mjs). Without --wait it ends once uploaded, with the delivery id of the upload; with --wait it follows it
// until Apple has processed it, which takes from minutes to half an hour. --action list gives the builds of the app of
// the project, or of --bundle-id, that App Store Connect has, the newest first: where each one is, from processed to
// TestFlight and the App Store (see publish/ios/builds.mjs). On Android, --action list gives the releases of the app
// of the project, or of --package, in each track of Google Play, the newest first, and the version codes it has
// uploaded (see publish/android/releases.mjs).
//
// On Android, the .aab is, by default, the one uno build makes of the project, signed with its upload key, of an app
// that Google Play has, made once in the Play Console with its first .aab uploaded there by hand, and with a version
// code that the app does not have. It goes to internal testing, as its release, for its testers, who get it in minutes,
// as a build goes to TestFlight on iOS: the Play Console promotes it to the other tracks, and to production (see
// publish/android/upload.mjs).
import { requireAppId } from '../lib/app-id.js'
import { parseFlags, resolveArgs, run } from '../lib/args.js'
import { ARGS } from './submit/args.mjs'
import { listAndroid, uploadAndroid } from './submit/android.mjs'
import { listIos, uploadIos } from './submit/ios.mjs'

export { ARGS }

async function main() {
    const args = resolveArgs(
        ARGS,
        parseFlags(ARGS, { description: 'Uploads a build to the store of its platform, or lists the ones it has.' }),
    )
    // The stores have no app of a provisional app id, and the first upload to Google Play takes it.
    requireAppId(
        args.platform === 'android' ? args.package : args['bundle-id'],
        args.platform === 'android' ? 'Google Play' : 'App Store Connect',
    )
    if (args.platform === 'android') return args.action === 'list' ? listAndroid(args) : uploadAndroid(args)
    return args.action === 'list' ? listIos(args) : uploadIos(args)
}

run(main)
