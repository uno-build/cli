// The places of the credentials that a link opens, by name, each { platform, section, label }: the
// tab of the platform, the id of its section (see Sections in CredentialsTab), and the label of that
// section, which a link to it shows too, so that renaming a section renames its links. A link takes
// a place from here, never its ids by hand: SECTIONS is what CredentialsTab draws, so a place that
// is not in it fails the test of places.
export const PLACES = {
    iosProfiles: { platform: 'apple', section: 'projects', label: 'Profiles (iOS)' },
    appleCertificates: { platform: 'apple', section: 'certificates', label: 'Certificates (.p12)' },
    appStoreConnectKey: {
        platform: 'apple',
        section: 'app-store-connect',
        label: 'App Store Connect API key (.p8)',
    },
    androidKeystores: { platform: 'android', section: 'projects', label: 'Keystores' },
    serviceAccountKey: {
        platform: 'android',
        section: 'service-account',
        label: 'Google Service Account Key',
    },
}

// The sections of each platform of the credentials, in the order of their tabs.
export const SECTIONS = {
    apple: [PLACES.iosProfiles, PLACES.appleCertificates, PLACES.appStoreConnectKey],
    android: [PLACES.androidKeystores, PLACES.serviceAccountKey],
}

// The place where the key of the store of a platform is kept, which Submit lacks without it.
export const storeKeyPlace = (platform) =>
    platform === 'ios' ? PLACES.appStoreConnectKey : PLACES.serviceAccountKey

// The place that fixes an error of uno build or uno submit, as its event gives it, { code, message },
// or undefined: the keystore, the profile or the certificate the build lacks, or the key of App
// Store Connect that submit lacks.
export function errorPlace(error) {
    if (error?.code === 'no_api_key') return PLACES.appStoreConnectKey
    if (error?.code === 'no_service_account_key') return PLACES.serviceAccountKey
    if (error?.code !== 'missing_credentials') return undefined
    if (/keystore/i.test(error.message)) return PLACES.androidKeystores
    if (/provisioning profile of this project/i.test(error.message)) return PLACES.iosProfiles
    if (/certificate|Mac App Store|Mac Installer Distribution|macOS signing/i.test(error.message)) return PLACES.appleCertificates
    return undefined
}

// The link of the second row of a failed build or upload to the place that fixes it, when one does.
export function placeLink(place, onAccount) {
    return place && onAccount ? { label: place.label, onPress: () => onAccount(place) } : undefined
}
