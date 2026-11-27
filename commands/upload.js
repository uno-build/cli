// Uploads a build to the store of its platform: an .ipa of iOS to App Store Connect, for TestFlight and the App Store,
// with the team key that uno keeps for its team (see uno credentials). "uno upload --help" lists the options,
// generated from ARGS.
//
// Usage: uno upload --platform ios [--file <App.ipa>] [--issuer-id <id>] [--wait]
//
// The .ipa is, by default, the one uno build makes of the project of the folder for a device; it has to be signed for
// the App Store, of an app that App Store Connect has, made once on its website, and with a build number that the app
// does not have for its version. It runs the scripts of publish/ios, which a server runs as they are (see
// upload/ios.mjs). Without --wait it ends once uploaded, with the delivery id of the upload; with --wait it follows it
// until Apple has processed it, which takes from minutes to half an hour.
import { parseFlags, resolveArgs, run } from '../lib/args.js'
import { ARGS } from './upload/args.mjs'
import { uploadIos } from './upload/ios.mjs'

export { ARGS }

async function main() {
    const args = resolveArgs(
        ARGS,
        parseFlags(ARGS, { description: 'Uploads a build to the store of its platform.' }),
    )
    return uploadIos(args)
}

run(main)
