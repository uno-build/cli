// The TUI of uno: runs the app of a project on the web, on iOS simulators and devices and on
// Android emulators and devices, like uno run, with the log of each one, and stops them. In a
// folder without a project, it offers to create one, like uno create, and then opens it. "uno"
// without a command opens the TUI in the folder it runs in (see bin/uno.js).
//
//   node --import ./tui/jsx.js tui/main.jsx [project folder]
//   npm run tui -- <project folder>      (the folder npm runs in, without one)
import { existsSync, statSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
    Box,
    Text,
    render,
    useApp,
    useBoxMetrics,
    useFocusManager,
    useInput,
    useWindowSize,
} from 'ink'
import { keystoreOpens, keystorePassword } from '../commands/build/android/sign.mjs'
import { ARGS as BUILD_ARGS } from '../commands/build/args.mjs'
import { P12_PASSWORD_ARG, asFlags as buildFlags } from '../commands/build/ios/args.mjs'
import { ARGS as CREATE_ARGS } from '../commands/create/args.mjs'
import { apiKeyOptions, profileCertificateOptions } from '../commands/credentials/args.mjs'
import { ARGS as RUN_ARGS, deviceOption, devicesOfKinds, findDevice, setDevices } from '../commands/run/args.mjs'
import { installTarget, listBuilds } from '../lib/builds.js'
import { Button } from './components/Button.jsx'
import { CredentialsTab } from './components/CredentialsTab.jsx'
import { BuildTable, builtFile, resultOf } from './components/BuildTable.jsx'
import { SubmitTable } from './components/SubmitTable.jsx'
import { DeviceList, subtitle, targetTitle, targetVersion } from './components/DeviceList.jsx'
import { Image } from './components/Image.jsx'
import { LogView } from './components/LogView.jsx'
import { PathLabel } from './components/PathLabel.jsx'
// The logo is out for now; to bring it back, see NoProjectScreen.
// import { LOGO_SIZE, Logo } from "./components/Logo.jsx"
import { QuestionsDialog } from './components/QuestionsDialog.jsx'
import { RecentList, recentListFits, recentListHeight } from './components/RecentList.jsx'
import { Sentence } from './components/Sentence.jsx'
import { Selectable, SelectionGroup, SelectionProvider } from './components/Selectable.jsx'
import { Rule, VerticalRule } from './components/Rule.jsx'
import {
    BAR_ROWS,
    CommandBar,
    SelectionToast,
    SessionPanel,
    panelHeight,
} from './components/Session.jsx'
import { Tab, Tabs } from './components/Tab.jsx'
import { UPDATE_BANNER_ROWS, UpdateBanner, useUpdate } from './components/UpdateBanner.jsx'
import { FocusVisibility } from './focus.js'
import { MouseContext, createMouseInput } from './mouse.js'
import { toOptions } from '../lib/args.js'
import {
    IOS_DISTRIBUTIONS,
    savedApiKeys,
    savedCertificates,
    savedKeystore,
    savedProfile,
} from '../lib/credentials.js'
import { DISTRIBUTIONS, IDENTITY_KINDS } from '../lib/apple.js'
import { projectPackageName } from '../lib/google.js'
import {
    forgetRecent,
    projectConfig,
    projectName,
    recentProjects,
    rememberProject,
} from '../lib/projects.js'
import { appIdArg } from './app-id.js'
import { dateText } from './events.js'
import { Runner, findDevices, runUno, useTargets } from './runner.js'
import { PLACES } from './places.js'
import { SCREEN_MARGIN, theme } from './theme.js'

const START_DIR = resolve(process.argv[2] ?? process.env.INIT_CWD ?? process.cwd())
// The questions check folders against the current one, like uno create does with --dir.
process.chdir(START_DIR)

// The width of the column of what runs, left of the log.
const SIDE_COLUMN = 34
const CLOUD_ICON = new URL('./assets/cloud.png', import.meta.url)

const isProject = (dir) => existsSync(join(dir, 'uno.config.json'))

// How many apps, builds and uploads, as words: 1 app, 2 apps and 1 build, 1 app, 1 build and 1 upload.
const countText = ({ apps, builds, uploads }) => {
    const words = [
        apps && `${apps} app${apps === 1 ? '' : 's'}`,
        builds && `${builds} build${builds === 1 ? '' : 's'}`,
        uploads && `${uploads} upload${uploads === 1 ? '' : 's'}`,
    ].filter(Boolean)
    return words.length > 1
        ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
        : words.join('')
}

// What the questions of uno run need before they are asked: the devices of the platform, looked up
// without blocking the TUI, as they take about a second, and each time the dialog opens, so that a
// device plugged in meanwhile shows.
const RUN_PREPARE = {
    device: {
        text: 'Looking for devices',
        run: async ({ platform }) => setDevices(platform, await findDevices(platform)),
    },
}

// What to run for the answers of the run dialog, as a target of the runner: "uno run" with every
// answer as a flag, so it asks nothing. build: the id of a build of the history to install and run
// as it is, with --build, instead of building the app.
function runTarget({ platform, device, team, build }) {
    const from = build ? ['--build', build] : []
    if (platform === 'web')
        return { key: 'web', label: 'Web', detail: 'Browser', platformName: 'Web', args: ['run', ...from, '--platform', 'web'] }
    const found = findDevice(platform, device)
    return {
        key: `${platform}:${found.udid}`,
        label: found.name,
        detail: found.kind,
        platformName: PLATFORM_NAMES[platform],
        os: found.os,
        args: [
            'run',
            ...from,
            '--platform',
            platform,
            '--device',
            found.udid,
            ...(team ? ['--team', team] : []),
        ],
    }
}

// The question of where a build of the history installs and runs, Run of the table of the builds: the devices of its platform of the kinds it takes (see installTarget), looked for first.
function installArgs({ platform, kinds }) {
    return {
        device: {
            badge: 'device',
            description: 'Where should it run?',
            options: () => devicesOfKinds(platform, kinds).map((device) => deviceOption(platform, device)),
            default: () => devicesOfKinds(platform, kinds)[0].udid,
        },
    }
}
const installPrepare = ({ platform }) => ({
    device: { text: 'Looking for devices', run: async () => setDevices(platform, await findDevices(platform)) },
})

// The questions of the run dialog: those of uno run, and the app id, when an iPhone or an iPad runs
// it, which Xcode registers in the team that signs it, while the project has the provisional one.
const RUN_DIALOG_ARGS = {
    ...RUN_ARGS,
    'app-id': appIdArg(
        (args) => args.platform === 'ios' && findDevice('ios', args.device)?.kind === 'device',
        { team: (args) => args.team },
    ),
}

// What to build for the answers of the build dialog, as a target of the runner: "uno build" with
// every answer as a flag, so it asks nothing. Each build has a row of its own, apart from the ones
// before it, also of the same options: it is not run again. type is what it builds, as the table of
// the builds shows it: for iOS, the distribution, and for Android, the format, not how it is signed,
// which its command says, nor that it is a release build, which every build of the TUI is, signed.
// store is the platform of a build that goes to a store, which the tab of Submit has (see
// SubmitTable): one for the App Store on iOS, and an AAB on Android, which the TUI always signs.
const PLATFORM_NAMES = { ios: 'iOS', android: 'Android', web: 'Web' }
const DISTRIBUTION_NAMES = {
    'app-development': 'App development',
    'ad-hoc': 'Ad hoc',
    'app-store': 'App Store',
    enterprise: 'Enterprise',
}
function buildDetail({ platform, target, configuration, distribution, signing, format }) {
    if (platform === 'ios') {
        const debug = configuration === 'debug' ? ', debug' : ''
        if (target === 'simulator') return `Simulator${debug}`
        // Built unsigned on the command line, for no distribution yet.
        if (signing === 'unsigned') return `Unsigned${debug}`
        return `${DISTRIBUTION_NAMES[distribution]}${debug}`
    }
    if (platform === 'android') return format.toUpperCase()
    return 'Site'
}

// A build of the history of the project (see lib/builds.js), as a row of the table of the builds, like
// the targets of the builder: built or failed, with its manifest as its result, and its error, but
// without commands, whose logs the TUI does not keep. store, as buildTarget gives it, for an .ipa for
// the App Store or a signed .aab, which the tab of Submit uploads.
function historyBuild(manifest) {
    const store =
        manifest.status === 'built' &&
        ((manifest.platform === 'ios' && manifest.distribution === 'app-store' && manifest.ipa) ||
            (manifest.platform === 'android' && manifest.signing === 'keystore' && manifest.aab))
    return {
        store: store ? manifest.platform : undefined,
        key: `history:${manifest.id}`,
        id: manifest.id,
        status: manifest.status === 'built' ? 'exited' : 'failed',
        label: PLATFORM_NAMES[manifest.platform] ?? manifest.platform,
        type: buildDetail(manifest),
        ...(manifest.status === 'built' ? { result: manifest } : { error: manifest.error }),
    }
}

// The id of the build of the history that a build of the session made: in its result, or in its
// error when it failed and stayed.
function historyId(build) {
    const last = build.commands?.findLast((command) => command.args[0] === 'build')
    return last?.result?.id ?? last?.error?.id
}

// The passwords the TUI asks go in the environment of the build, not in its flags, so that they
// are in no command line nor in the log.
const SECRETS = {
    'identity-password': 'UNO_IDENTITY_PASSWORD',
    'keystore-password': 'UNO_KEYSTORE_PASSWORD',
}
// Creating or importing the credentials of the project goes before the build, which then signs with
// them: the keystore of Android, or the provisioning profile of iOS, and the certificate it includes
// when uno keeps none of its kind. The team key that creates the certificate is an argument of uno
// credentials, not of uno build.
const CREDENTIALS_ONLY = ['issuer-id', 'app-id']
function buildTarget(asked) {
    const { platform, ...given } = asked
    const making = given.signing === 'create' || given.signing === 'import'
    const answers = making
        ? { ...given, signing: platform === 'ios' ? 'managed' : 'project' }
        : given
    const flags = Object.fromEntries(
        Object.entries(answers).filter(
            ([name]) =>
                !(name in SECRETS) &&
                !CREDENTIALS_ONLY.includes(name) &&
                !(making && name === 'keystore'),
        ),
    )
    const env = Object.fromEntries(
        Object.entries(SECRETS)
            .filter(([name]) => answers[name] !== undefined)
            .map(([name, variable]) => [variable, answers[name]]),
    )
    const type = buildDetail({ platform, ...answers })
    const store =
        (platform === 'ios' && given.distribution === 'app-store') ||
        (platform === 'android' && given.format === 'aab')
    return {
        key: `${platform}:${type}:${Date.now()}`,
        label: PLATFORM_NAMES[platform],
        detail: type,
        type,
        store: store ? platform : undefined,
        args: ['build', '--platform', platform, ...buildFlags(flags)],
        env: Object.keys(env).length > 0 ? env : undefined,
        before:
            platform === 'ios'
                ? iosCredentialsFirst(given)
                : given.signing === 'create'
                  ? [[...ANDROID_KEYSTORE, 'create']]
                  : given.signing === 'import'
                    ? [[...ANDROID_KEYSTORE, 'import', '--file', resolve(given.keystore)]]
                    : [],
    }
}

// The team of Apple that signs an iOS build, which the app id is registered in: the one of Xcode, or
// the one of the certificate, or of the key that creates it; undefined when it is not known.
function signingTeam(given) {
    if (given.signing === 'team') return given.team
    if (given.certificate)
        return savedCertificates().find((certificate) => certificate.id === given.certificate)?.team
    return savedApiKeys().find((key) => key.issuerId === given['issuer-id'])?.team ?? undefined
}

// What uno credentials does before an iOS build of a project without a profile for its
// distribution: create one, with the certificate given, or with a new one
// of its kind, made first with the team key given, which is then the only one of its kind that
// uno keeps, which the profile and the build take.
const IOS_CREDENTIALS = ['credentials', '--platform', 'ios', '--type']
function iosCredentialsFirst(given) {
    const id = projectConfig(process.cwd())?.id
    if (given.signing !== 'create') return []
    const certificate = given.certificate
    return [
        ...(certificate
            ? []
            : [
                  [
                      ...IOS_CREDENTIALS,
                      'certificate',
                      '--action',
                      'create',
                      '--kind',
                      DISTRIBUTIONS[given.distribution].identity,
                      '--issuer-id',
                      given['issuer-id'],
                  ],
              ]),
        [
            ...IOS_CREDENTIALS,
            'profile',
            '--action',
            'create',
            '--distribution',
            given.distribution,
            ...(certificate ? ['--certificate', certificate] : []),
            '--project',
            id,
        ],
    ]
}

// The team key that creates the certificate of a profile created before an iOS build, when uno
// keeps none of its kind: asked only when it keeps the keys of more than one team.
const ISSUER_ARG = {
    badge: 'team',
    description: 'With the key of which team?',
    options: () => apiKeyOptions(),
    default: () => apiKeyOptions()[0]?.value,
    ask: () => apiKeyOptions().length > 1,
    when: (args) =>
        args.platform === 'ios' &&
        args.signing === 'create' &&
        profileCertificateOptions(args.distribution).length === 0,
}

// The keystore to import for the project, or the other one that signs the build, and its password,
// asked only when the .password file next to it, if any, does not open it, and checked as it is
// typed.
const KEYSTORE_ARG = {
    ...BUILD_ARGS.keystore,
    description: (args) =>
        args.signing === 'import'
            ? 'Which keystore? It is kept for the project'
            : BUILD_ARGS.keystore.description,
    when: (args) =>
        args.platform === 'android' && (args.signing === 'import' || args.signing === 'keystore'),
}
const KEYSTORE_PASSWORD_ARG = {
    badge: 'password',
    description: 'What is the password of the keystore?',
    default: '',
    secret: true,
    ask: (args) =>
        keystoreOpens(resolve(args.keystore), keystorePassword(resolve(args.keystore))) !== true,
    validate: (value, args) =>
        keystoreOpens(resolve(args.keystore), value) === false
            ? `Wrong password for ${args.keystore}`
            : true,
    when: (args) => Boolean(args.keystore),
}

// The questions of the build dialog: those of uno build, and after the .p12 and the keystore their
// passwords, which only the TUI asks.
const AFTER = {
    signing: [
        ['issuer-id', ISSUER_ARG],
    ],
    'identity-p12': [['identity-password', P12_PASSWORD_ARG]],
    keystore: [['keystore-password', KEYSTORE_PASSWORD_ARG]],
}
// The keystore of the project open, which a release build of Android signs with: { id, keystore },
// keystore being what uno credentials keeps of it (see lib/credentials.js), or undefined.
function projectKeystore() {
    const id = projectConfig(process.cwd())?.id
    return { id, keystore: id ? savedKeystore(id) : undefined }
}

// The signing of a release build of Android, as the TUI asks it: the keystore of the project with
// when it expires and the start of its SHA-256, so that it is known which one it is, or, when the
// project has none, Create a project keystore or Import a keystore, which uno credentials makes or
// imports for the project before the build. --keystore, which signs with one that uno
// does not keep, is for CI, and the TUI offers it only to a project without an id in its
// uno.config.json, which uno keeps no keystore for. A build of the TUI is always signed, on iOS
// too: an unsigned one, to sign it later, is for the command line, and so is a .p12 or an identity
// of the keychain that uno does not keep, like in CI, which uno credentials imports as a
// certificate otherwise. On iOS that leaves two: Project credentials, or Xcode team. On Android it is asked only
// when there is something to choose, Create or Import: with the keystore of the project, or
// without an id, it takes its default, project or keystore, which the command still shows.
const ANDROID_KEYSTORE = ['credentials', '--platform', 'android', '--type', 'keystore', '--action']
const SIGNING_ARG = {
    ...BUILD_ARGS.signing,
    ask: (args) => {
        if (args.platform !== 'android') return true
        const { id, keystore } = projectKeystore()
        return Boolean(id) && !keystore
    },
    options: (args) => {
        const options = toOptions(BUILD_ARGS.signing.options).filter(
            (option) => !option.when || option.when(args),
        )
        const signed = options.filter((option) => option.value !== 'unsigned')
        if (args.platform === 'ios')
            return iosSigningOptions(
                signed.filter((option) => !['p12', 'keychain'].includes(option.value)),
                args.distribution,
            )
        if (args.platform !== 'android') return signed
        const { id, keystore } = projectKeystore()
        return signed.flatMap((option) => {
            if (option.value === 'keystore') return id ? [] : [option]
            if (option.value !== 'project') return [option]
            if (keystore) {
                const sha = `${keystore.sha256.split(':').slice(0, 4).join(':')}…`
                return [{ ...option, hint: `(expires ${dateText(keystore.expires, { time: false })} · ${sha})` }]
            }
            if (id)
                return [
                    {
                        value: 'create',
                        label: 'Create a project keystore',
                        hint: '(a new one)',
                    },
                    {
                        value: 'import',
                        label: 'Import a keystore',
                        hint: '(one you already have)',
                    },
                ]
            return []
        })
    },
    // What is wrong with the profile of the project for iOS, in red, when it would not sign.
    danger: (args) => (args.platform === 'ios' ? profileProblem(args.distribution) : undefined),
    // Why there is no Create the profile, which takes a key of App Store Connect, with a link to it.
    warning: (args) =>
        args.platform === 'ios' &&
        !projectProfile(args.distribution) &&
        projectConfig(process.cwd())?.id &&
        apiKeyOptions().length === 0
            ? {
                  parts: [
                      'To create a profile you need an ',
                      { link: PLACES.appStoreConnectKey.label, to: PLACES.appStoreConnectKey },
                      '.',
                  ],
              }
            : undefined,
    default: (args, given) => {
        const way = BUILD_ARGS.signing.default(args, given)
        if (args.platform === 'ios') {
            if (way === 'team') return way
            return iosSigningOptions([{ value: 'managed' }], args.distribution)[0]?.value ?? 'team'
        }
        if (args.platform !== 'android') return way
        const { id, keystore } = projectKeystore()
        return keystore ? 'project' : id ? 'create' : 'keystore'
    },
}

// The profile of the project open for a distribution of iOS, as uno credentials keeps it (see
// lib/credentials.js), or undefined.
function projectProfile(distribution) {
    const id = projectConfig(process.cwd())?.id
    return id ? savedProfile(id, distribution) : undefined
}

// The signing of an iOS build for a distribution, as the TUI asks it: Project credentials with the
// profile of the project, by when it expires; or, when the project has none, Create the profile,
// with Apple, when uno keeps a team key, and with a certificate of its kind, which it makes too when
// it keeps none, which uno credentials does for the project before the build; without a team key,
// neither, and Xcode team signs it. A project without an id has Project credentials, which says so.
// A profile of its own is imported in Credentials, with the .p12 of its certificate.
function iosSigningOptions(options, distribution) {
    const id = projectConfig(process.cwd())?.id
    const profile = projectProfile(distribution)
    const name = DISTRIBUTION_NAMES[distribution]
    return options.flatMap((option) => {
        if (option.value !== 'managed') return [option]
        if (profile)
            return [
                {
                    ...option,
                    hint: `(the ${name} profile, expires ${dateText(profile.expires, { time: false })})`,
                },
            ]
        if (!id) return [{ ...option, hint: '(the project has no id in uno.config.json)' }]
        const kind = IDENTITY_KINDS[DISTRIBUTIONS[distribution].identity].name
        if (apiKeyOptions().length === 0) return []
        return [
            {
                value: 'create',
                label: `Create the ${name} profile`,
                hint:
                    profileCertificateOptions(distribution).length > 0
                        ? '(with Apple, for the project)'
                        : `(and an ${kind} certificate, with Apple)`,
            },
        ]
    })
}

// What Apple says of the profiles of the project open, by their id, as uno credentials lists them:
// asked when the Build dialog opens (see askApple), and read by profileProblem; and the status in
// Apple of the certificates uno keeps, by their id, read by certificateOptions.
let appleSays = new Map()
let certificateStatus = new Map()
let asking = null

// Asks Apple, with uno credentials, what it says of the profiles of the project open, and of the
// certificates uno keeps, once for each time the Build dialog opens, in the background: the dialog
// waits for it only if it reaches the signing before Apple answers, and for no longer than
// ASK_APPLE_FOR. Without an answer, as without a network, there is no warning but the one of a
// profile expired, and no certificate is left out but the expired ones.
const ASK_APPLE_FOR = 8000
function askApple() {
    const id = projectConfig(process.cwd())?.id
    appleSays = new Map()
    certificateStatus = new Map()
    const certificates =
        savedCertificates().length > 0
            ? runUno(['credentials', '--platform', 'ios', '--type', 'certificate', '--action', 'list'])
                  .then(({ data }) => {
                      certificateStatus = new Map(
                          data.certificates.map((certificate) => [certificate.id, certificate.status]),
                      )
                  })
                  .catch(() => {})
            : Promise.resolve()
    const profiles =
        id && IOS_DISTRIBUTIONS.some((distribution) => savedProfile(id, distribution))
            ? runUno([
                  'credentials',
                  '--platform',
                  'ios',
                  '--type',
                  'profile',
                  '--action',
                  'list',
                  '--project',
                  id,
              ])
                  .then(({ data }) => {
                      appleSays = new Map(data.profiles.map((profile) => [profile.id, profile]))
                  })
                  .catch(() => {})
            : Promise.resolve()
    asking = Promise.all([profiles, certificates])
}
const BUILD_PREPARE = {
    signing: {
        text: 'Asking Apple about the profiles and certificates',
        run: ({ platform }) =>
            platform === 'ios'
                ? Promise.race([
                      asking,
                      new Promise((resolve) => setTimeout(resolve, ASK_APPLE_FOR)),
                  ])
                : Promise.resolve(),
    },
}

// Why the profile of the project for a distribution would not sign: expired, or invalid or deleted in
// Apple, or its certificate revoked, as Apple said when the dialog opened; undefined when it would,
// or when there is none.
function profileProblem(distribution) {
    const profile = projectProfile(distribution)
    if (!profile) return undefined
    const name = DISTRIBUTION_NAMES[distribution]
    // Each with a link to the profiles in Credentials, where it is removed and created again.
    const again = (why) => ({
        parts: [
            `${why}: remove it and create it again in `,
            { link: PLACES.iosProfiles.label, to: PLACES.iosProfiles },
            '.',
        ],
    })
    if (new Date(profile.expires) < new Date())
        return again(`The ${name} profile expired on ${dateText(profile.expires, { time: false })}`)
    const apple = appleSays.get(profile.id)
    if (apple?.status === 'invalid') return again(`Apple says the ${name} profile is invalid`)
    if (apple?.status === 'deleted') return again(`Apple no longer has the ${name} profile`)
    if (apple?.certificateStatus === 'revoked')
        return again(`The certificate of the ${name} profile was revoked`)
    return undefined
}

// The holder of a certificate, as its name says it after its kind, without the team: Jose Mariano
// Gonzalez Hernandez of Apple Distribution: Jose Mariano Gonzalez Hernandez (45YS5T7MMZ), cut with
// … after HOLDER_WIDTH characters, so that the rest of the option fits.
const HOLDER_WIDTH = 13
function certificateHolder(name) {
    const holder = name.replace(/^[^:]*:\s*/, '').replace(/\s*\([^)]*\)$/, '')
    return holder.length > HOLDER_WIDTH ? `${holder.slice(0, HOLDER_WIDTH - 1).trimEnd()}…` : holder
}

// The certificates uno keeps that may sign a build of Project credentials, or the profile created
// for it, by their id: of the kind of the distribution, not expired nor revoked in Apple, as it said
// when the dialog opened, and, when the profile is the one of the project, among the ones it
// includes. Each as its holder, its id in Apple, or else the start of its SHA-1, and when it
// expires, since their names, of their kind, holder and team, are often the same; the kind is in
// the question. They come the one that expires last first, which is newest, and the default.
function certificateOptions(args) {
    const kind = DISTRIBUTIONS[args.distribution]?.identity
    const profile =
        args.profile || args.signing === 'create' ? undefined : projectProfile(args.distribution)
    return savedCertificates()
        .filter(
            (certificate) =>
                certificate.kind === kind &&
                new Date(certificate.expires) > new Date() &&
                !['revoked', 'expired'].includes(certificateStatus.get(certificate.id)),
        )
        .filter((certificate) => !profile || profile.certificates.includes(certificate.sha1))
        .map((certificate, index) => ({
            value: certificate.id,
            label: [
                certificateHolder(certificate.name),
                certificate.appleId ?? `${certificate.sha1.slice(0, 8)}…`,
                `exp: ${dateText(certificate.expires, { time: false })}`,
            ].join(' · '),
            hint: index === 0 ? '(newest)' : undefined,
        }))
}

// Which certificate signs a build of Project credentials, and the profile created for it, asked when
// uno keeps more than one that may; the only one is passed without asking. With none, the build says
// what to import, or, when the profile is created, a certificate is created first.
const CERTIFICATE_ARG = {
    ...BUILD_ARGS.certificate,
    description: (args) =>
        `Which ${IDENTITY_KINDS[DISTRIBUTIONS[args.distribution].identity].name} certificate?`,
    options: certificateOptions,
    default: (args) => certificateOptions(args)[0]?.value ?? '',
    ask: (args) => certificateOptions(args).length > 1,
    when: (args) =>
        BUILD_ARGS.certificate.when(args) ||
        (args.signing === 'create' &&
            args.platform === 'ios' &&
            BUILD_ARGS.certificate.when({ ...args, signing: 'managed' })),
}

// How an iOS build is distributed, as the TUI asks it: App Store first, and without enterprise,
// which needs an Enterprise team that almost nobody has; --distribution enterprise still takes it.
const DISTRIBUTION_ARG = {
    ...BUILD_ARGS.distribution,
    options: BUILD_ARGS.distribution.options.filter((option) => option.value !== 'enterprise'),
    default: 'app-store',
}

// The variant of an Android build, which the TUI never asks: release, like an iOS build, since a
// debug APK is what uno run makes. On the command line it is debug unless --release.
const RELEASE_ARG = { ...BUILD_ARGS.release, default: true, ask: false }

// The app id, last, while the project has the provisional one: a signed iOS build for a device
// registers it in Apple, and an AAB goes to Google Play, which takes it with its first upload.
const APP_ID_ARG = appIdArg(
    (args) =>
        (args.platform === 'ios' && args.target !== 'simulator' && args.signing !== 'unsigned') ||
        (args.platform === 'android' && args.format === 'aab'),
    { team: (args) => (args.platform === 'ios' ? signingTeam(args) : undefined) },
)

// The format of an Android build, as the TUI asks it: AAB by default, since a release build is
// mostly to publish on Google Play. On the command line it is APK unless --format aab.
const FORMAT_ARG = { ...BUILD_ARGS.format, default: 'aab' }

const BUILD_DIALOG_ARGS = Object.fromEntries(
    Object.entries({
        ...BUILD_ARGS,
        distribution: DISTRIBUTION_ARG,
        release: RELEASE_ARG,
        format: FORMAT_ARG,
        signing: SIGNING_ARG,
        certificate: CERTIFICATE_ARG,
        keystore: KEYSTORE_ARG,
        'app-id': APP_ID_ARG,
    }).flatMap(([name, arg]) => [[name, arg], ...(AFTER[name] ?? [])]),
)

// The answers of a dialog as the flags of their command.

const asFlags = (answers) =>
    Object.entries(answers).flatMap(([name, value]) => [`--${name}`, value])

// The folder in view, Account over it when open, the bar of the commands under them, with their
// panel over everything when open (see Session.jsx), and quitting: it stops whatever any screen
// runs first. A project opened stays open: there is no going back to the start screen from it.
// Account covers the screen without closing it, so that what the project runs goes on meanwhile,
// and so does the panel. While a dialog is open, the bar takes no clicks nor keys.
function App() {
    const { exit } = useApp()
    const { columns, rows } = useWindowSize()
    const [dir, setDir] = useState(START_DIR)
    const [quitting, setQuitting] = useState(false)
    const [account, setAccount] = useState(false)
    // The panel of the commands, when open: { initial }, the id of the command it opens on.
    const [logs, setLogs] = useState(null)
    // Whether a dialog is open, over the screen or over Account.
    const [screenModal, setScreenModal] = useState(false)
    const [accountModal, setAccountModal] = useState(false)
    const update = useUpdate()
    const { installing = false, restarting = false } = update ?? {}
    const updating = installing || restarting
    const covered = Boolean(logs) || updating
    const modal = account ? accountModal : screenModal

    // Let npm finish replacing the package if Ctrl+C arrives during an update. Otherwise,
    // show the result briefly and let the driver reopen the current project after Ink exits.
    useEffect(() => {
        if (installing) return
        if (quitting) {
            Promise.all([...Runner.all].map((runner) => runner.stopAll())).then(() => exit())
        } else if (restarting) {
            const timer = setTimeout(() => exit({ restart: dir }), 700)
            return () => clearTimeout(timer)
        }
    }, [quitting, installing, restarting, dir, exit])

    useInput((input, key) => {
        if (key.ctrl && input === 'c') setQuitting(true)
    })

    const open = (projectDir) => {
        process.chdir(projectDir)
        setDir(projectDir)
    }

    // A project that opens goes first in the list of the start screen: the folder where the TUI
    // starts, one opened from that list and one just created.
    useEffect(() => {
        if (isProject(dir)) rememberProject(dir, { opened: true })
    }, [dir])

    // The bar at the bottom takes the margin under it (see BAR_ROWS).
    const width = Math.max(0, columns - SCREEN_MARGIN * 2)
    const height = Math.max(0, rows - SCREEN_MARGIN)
    // The screens take what the command bar and the optional update banner leave.
    const screenHeight = Math.max(0, height - BAR_ROWS - (update ? UPDATE_BANNER_ROWS : 0))
    const logsHeight = panelHeight(height, screenHeight)

    return (
        <Box
            width={columns}
            height={rows}
            padding={SCREEN_MARGIN}
            paddingBottom={0}
            backgroundColor={theme.bg.page}
        >
            <Box width={width} height={height} flexDirection="column" overflow="hidden">
                <FocusVisibility />
                {update && (
                    <UpdateBanner
                        update={update}
                        width={width}
                        inert={quitting || modal || Boolean(logs)}
                        quitting={quitting}
                    />
                )}
                <Box width={width} height={screenHeight} flexShrink={0} flexDirection="column">
                    {isProject(dir) ? (
                        <ProjectScreen
                            key={dir}
                            dir={dir}
                            width={width}
                            height={screenHeight}
                            quitting={quitting}
                            covered={account || covered}
                            onAccount={(to) => setAccount(to ?? {})}
                            onModal={setScreenModal}
                            onLogs={(initial) => setLogs({ initial })}
                        />
                    ) : (
                        <NoProjectScreen
                            key={dir}
                            dir={dir}
                            width={width}
                            height={screenHeight}
                            quitting={quitting}
                            covered={account || covered}
                            onAccount={() => setAccount({})}
                            onOpen={open}
                            onModal={setScreenModal}
                        />
                    )}
                    {account && (
                        <AccountScreen
                            dir={dir}
                            to={account}
                            width={width}
                            height={screenHeight}
                            quitting={quitting}
                            covered={covered}
                            onModal={setAccountModal}
                            onClose={() => {
                                setAccount(false)
                                setAccountModal(false)
                            }}
                        />
                    )}
                </Box>
                <CommandBar
                    open={Boolean(logs)}
                    onToggle={(initial) => setLogs(logs ? null : { initial })}
                    inert={quitting || modal || updating}
                />
                {logs && (
                    <SessionPanel
                        top={height - BAR_ROWS - logsHeight}
                        width={width}
                        height={logsHeight}
                        initial={logs.initial}
                        onClose={() => setLogs(null)}
                    />
                )}
                {/* Over the bar, or over the panel while it is open, over everything. */}
                <SelectionToast
                    top={Math.max(0, height - BAR_ROWS - (logs ? logsHeight : 0) - 1)}
                    width={width}
                />
            </Box>
        </Box>
    )
}

// The header of both screens, like that of pine, in rows with a line under each: the project, its
// name, in white, and the path of its folder, in grey, on the left, and Account on the right, which
// opens the screen of the account; and then its tabs, run, build and submit. Without a project, the first
// row says on the left that the folder has no uno.config.json, in a quiet grey; there is no second. The
// path takes what the rest leaves, losing its start when that is not enough (see PathLabel).
// path, name: the folder and the name of the project, when one is open.
// note: what goes on, like Stopping 1 app…, in the place of Account.
// tab, onTab: those of the project, and without them there is no row of tabs.
// onAccount: opens the screen of the account.
// inert: nothing in it takes focus, keys nor clicks, like while a dialog is open.
const HEADER_ROWS = 2
function Header({ path, name, note, tab, onTab, onAccount, inert = false }) {
    const leftRef = useRef(null)
    const { width } = useBoxMetrics(leftRef)
    // The name keeps the room of the folder, which goes after it, and is cut at the end past that.
    const nameWidth = name
        ? Math.min(name.length, Math.max(1, width - 2 - (basename(path).length + 1)))
        : 0
    return (
        <Box flexShrink={0} flexDirection="column">
            <Box height={1} paddingX={2} justifyContent="space-between" gap={2}>
                <Box ref={leftRef} flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
                    {!onTab && (
                        <Text color={theme.text.tertiary} wrap="truncate-end">
                            No uno.config.json in this folder
                        </Text>
                    )}
                    {onTab && name && (
                        <Box flexShrink={0} width={nameWidth} marginRight={2}>
                            <Text color={theme.highlight} bold wrap="truncate-end">
                                {name}
                            </Text>
                        </Box>
                    )}
                    {onTab && path && (
                        <PathLabel
                            path={path}
                            width={width - (name ? nameWidth + 2 : 0)}
                            muted={Boolean(name)}
                            color={name ? theme.text.primary : undefined}
                        />
                    )}
                </Box>
                <Box flexShrink={0} gap={2}>
                    {note ? (
                        <Text color={theme.highlight}>{note}</Text>
                    ) : (
                        <Button
                            id="account"
                            label="☰ uno"
                            variant="link"
                            inert={inert}
                            onPress={onAccount}
                        />
                    )}
                </Box>
            </Box>
            <Rule marginX={1} />
            {onTab && (
                // A column less on the left: the space before the label of each tab keeps run in
                // line with the name.
                <Tabs>
                    <Tab
                        label="Run"
                        active={tab === 'run'}
                        onSelect={() => onTab('run')}
                        inert={inert}
                    />
                    <Tab
                        label="Build"
                        active={tab === 'build'}
                        onSelect={() => onTab('build')}
                        inert={inert}
                    />
                    <Tab
                        label="Submit"
                        active={tab === 'submit'}
                        onSelect={() => onTab('submit')}
                        inert={inert}
                    />
                    {/* Cloud is hidden until there is something in it: its tab, which shows
                        <ComingSoon title="Cloud" icon={CLOUD_ICON} />. */}
                </Tabs>
            )}
            {onTab && <Rule marginX={1} />}
        </Box>
    )
}

// The rows of the start, without a project: + create new project.
const START_ROWS = 1
const CREATE_LABEL = '+ Create new project'

// Whether the logo fits over the start, with two rows under it, between the header and the bottom,
// with a row above and below.
// const fitsLogo = (columns, rows) =>
//     columns >= LOGO_SIZE.columns + 4 && rows >= HEADER_ROWS + LOGO_SIZE.rows + 2 + START_ROWS + 2

// The projects opened before (see lib/projects.js), each with whether it is still there.
// The name is the one in its uno.config.json now, so that it changes with it.
const recentList = (list) =>
    recentProjects(list).map((project) => {
        const found = isProject(project.path)
        return { ...project, found, name: found ? projectName(project.path) : null }
    })

// A folder without uno.config.json: the projects opened before, to open one of them again, and
// Create new project, which asks the questions of uno create and runs it, with its log, and opens
// the project once it is made.
function NoProjectScreen({
    dir,
    width: columns,
    height: rows,
    quitting,
    covered,
    onAccount,
    onOpen,
    onModal,
}) {
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const [target] = useTargets(runner)
    const [mode, setMode] = useState('idle')
    const [projectDir, setProjectDir] = useState(null)
    const [recent, setRecent] = useState(() => recentList())
    const inert = mode !== 'idle' || quitting || covered

    useEffect(() => {
        onModal?.(mode === 'dialog')
    }, [mode])

    // As many of them as fit over + create new project, with a row between, and a row above and
    // below: two rows each, and a line between, under the title of the list (see RecentList).
    const body = rows - HEADER_ROWS
    const recentRows = Math.min(recent.length, recentListFits(body - 2 - 1 - START_ROWS))
    const recentHeight = recentListHeight(recentRows)
    // The width of the list, and of + create new project under it.
    const startWidth = Math.max(0, Math.min(64, columns - 4))

    // Back from the dialog or from a failed create, the focus goes back to the list, or else to
    // the button, and so it does when the list empties.
    useEffect(() => {
        if (mode === 'idle' && !covered) focus(recentRows > 0 ? 'recent' : 'create')
    }, [mode, covered, recentRows > 0])

    // Done: uno create exits with 0 once it installed the dependencies.
    const done = target?.status === 'exited' && projectDir && isProject(projectDir)
    useEffect(() => {
        if (done) onOpen(projectDir)
    }, [done])

    const create = (answers) => {
        setProjectDir(resolve(dir, answers.dir))
        runner.start({
            key: 'create',
            label: answers.title,
            detail: answers.dir,
            args: ['create', ...asFlags(answers)],
        })
        setMode('creating')
    }

    const failed = mode === 'creating' && target && !target.command && !done
    // With the logo:
    // const logo = fitsLogo(columns, rows)
    // const content = START_ROWS + (logo ? LOGO_SIZE.rows + 2 : 0)
    // Centred, an odd number of rows left over would put the start at half a row, which Ink rounds
    // down for the text and up for the boxes, so they come out a row closer or further apart: the
    // odd one goes at the bottom. Above the content is the header.
    const content = START_ROWS + (recentRows > 0 ? recentHeight + 1 : 0)
    const odd = (body - content) % 2
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            <Header note={quitting ? 'Closing…' : null} onAccount={onAccount} inert={inert} />
            <SelectionGroup inert={quitting || covered}>
                {mode === 'creating' ? (
                    <Box
                        flexGrow={1}
                        flexBasis={0}
                        flexDirection="column"
                        paddingX={2}
                        paddingY={1}
                        gap={1}
                        overflow="hidden"
                    >
                        <LogView
                            source="create"
                            title={target?.label ?? 'Create'}
                            note={target?.detail}
                            lines={target?.lines ?? []}
                            inert={quitting || covered}
                            flexGrow={1}
                        />
                        {failed && (
                            <Button
                                id="back"
                                label="‹ Back"
                                variant="link"
                                autoFocus
                                inert={quitting || covered}
                                onPress={() => setMode('idle')}
                            />
                        )}
                    </Box>
                ) : (
                    <Box
                        flexGrow={1}
                        flexDirection="column"
                        alignItems="center"
                        justifyContent="center"
                        gap={1}
                        paddingBottom={odd}
                    >
                        {/* The logo, over Create new project, where it fits:
                        {logo && (
                            <Box marginBottom={1}>
                                <Logo />
                            </Box>
                        )}
                        */}
                        {recentRows > 0 && (
                            <RecentList
                                projects={recent}
                                rows={recentRows}
                                inert={inert}
                                onOpen={onOpen}
                                onRemove={(path) => setRecent(recentList(forgetRecent(path)))}
                                width={startWidth}
                                height={recentHeight}
                                flexShrink={0}
                            />
                        )}
                        {/* Under the list, in line with the paths of its projects, after their ›,
                            its label after the cell of its fill. */}
                        <Box
                            width={recentRows > 0 ? startWidth : undefined}
                            paddingLeft={recentRows > 0 ? 1 : 0}
                        >
                            <Button
                                id="create"
                                label={CREATE_LABEL}
                                variant="tinted"
                                inert={inert}
                                onPress={() => setMode('dialog')}
                            />
                        </Box>
                    </Box>
                )}
            </SelectionGroup>

            {mode === 'dialog' && (
                <QuestionsDialog
                    ARGS={CREATE_ARGS}
                    title="Create"
                    note="uno create"
                    onSubmit={create}
                    onCancel={() => setMode('idle')}
                />
            )}
        </Box>
    )
}

// A project, with a tab for what it runs, one for what it builds and one for what goes to the stores.
// Run has a list on the left, with + run under it, and the log of the one selected on the right;
// build, a table of the builds (see BuildTable), and submit, one of the builds that go to a store,
// which it uploads (see SubmitTable), whose logs open in the panel of the session. onLogs(id): opens
// that panel on a command. onAccount: opens the screen of the account, which Submit opens too for a
// team key.
function ProjectScreen({
    dir,
    width: columns,
    height: rows,
    quitting,
    covered,
    onAccount,
    onModal,
    onLogs,
}) {
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const builder = useMemo(() => new Runner(dir), [dir])
    const submitter = useMemo(() => new Runner(dir), [dir])
    // That of uno.config.json, or the folder for a project without one, created before.
    const name = useMemo(() => projectName(dir) ?? basename(dir), [dir])
    const targets = useTargets(runner)
    const sessionBuilds = useTargets(builder)
    const submits = useTargets(submitter)
    const [tab, setTab] = useState('run')
    // The builds of the history, read again on the tabs of the builds and of submit and when one of
    // the session ends, which has its own row instead; then the ones of the session, oldest first.
    const ended = sessionBuilds.filter((build) => build.status !== 'running').length
    // Changes when a build is deleted, which reads the history again.
    const [deleted, setDeleted] = useState(0)
    const history = useMemo(() => (tab === 'run' ? [] : listBuilds(dir)), [dir, tab, ended, deleted])
    const builds = useMemo(() => {
        const made = new Set(sessionBuilds.map(historyId).filter(Boolean))
        const past = history.filter((manifest) => !made.has(manifest.id)).reverse().map(historyBuild)
        return [...past, ...sessionBuilds]
    }, [history, sessionBuilds])
    const [selected, setSelected] = useState(null)
    const [selectedBuild, setSelectedBuild] = useState(null)
    // The platform of the tab of submit, iOS or Android.
    const [submitPlatform, setSubmitPlatform] = useState('ios')
    // The dialog open: null, "run", "build", or { install, ARGS, prepare }, of the build to install.
    const [dialog, setDialog] = useState(null)
    const inert = dialog !== null || quitting || covered

    useEffect(() => {
        onModal?.(dialog !== null)
    }, [dialog])

    const counts = () => ({
        apps: runner.active.length,
        builds: builder.active.length,
        uploads: submitter.active.length,
    })

    // The log shows the target selected, or else the last one run, and so for builds.
    const current = targets.find((target) => target.key === selected) ?? targets.at(-1)
    // One build at a time: iOS and Android bundle the same native bundle, in dist/.
    const building = builder.active.length > 0

    // Back from a dialog, and on a tab, the focus goes to + run, + build, or the table of submit
    // when it has anything.
    useEffect(() => {
        if (!dialog && !covered) focus(tab)
    }, [dialog, covered, tab])

    const start = (answers) => {
        const target = runTarget(answers)
        runner.start(target)
        setSelected(target.key)
        setDialog(null)
    }

    const startBuild = (answers) => {
        setDialog(null)
        if (building) return
        const build = buildTarget(answers)
        builder.start(build)
        setSelectedBuild(build.key)
    }

    // Installs a build of the history and runs it, in the tab of Run, as + Run does: on the device asked
    // for, or for the web its site in the browser, which needs no question.
    const install = (build, device) => {
        const id = build.id ?? historyId(build)
        const { platform } = installTarget(resultOf(build))
        const target = runTarget({ platform, device, build: id })
        setDialog(null)
        runner.start(target)
        setSelected(target.key)
        setTab('run')
    }
    const askInstall = (build) => {
        const target = installTarget(resultOf(build))
        if (target.reason) return
        if (target.platform === 'web') return install(build)
        setDialog({ install: build, ARGS: installArgs(target), prepare: installPrepare(target) })
    }

    // Deletes a build: its folder of the history, with uno builds, and its row. One of the
    // session that left no folder, cancelled or failed before it built, is only its row.
    const deleteBuild = (build) => {
        const id = build.id ?? historyId(build)
        const forget = () => {
            if (builder.targets.has(build.key)) builder.forget(build.key)
            setDeleted((count) => count + 1)
        }
        if (!id) return forget()
        runUno(['builds', '--action', 'delete', '--id', id], { cwd: dir })
            .catch(() => {})
            .finally(forget)
    }

    // A build of the session that goes to a store, uploaded with uno submit, as a build to test that
    // the store then takes into a release by hand: an .ipa to App Store Connect, followed until it is
    // in TestFlight, or an .aab to internal testing in Google Play, released to its testers, which
    // the Play Console promotes. One upload of each platform at a time, which the target of the
    // platform is, with the key of the build, so that the table knows it is the upload of that build
    // (see SubmitTable).
    const submit = (build) => {
        const platform = build.store
        const file = builtFile(build)
        if (!file || submitter.targets.get(platform)?.command) return
        const packageName = platform === 'android' ? projectPackageName(dir) : undefined
        submitter.start({
            key: platform,
            label: PLATFORM_NAMES[platform],
            detail: platform === 'android' ? 'Internal testing' : 'App Store',
            args: [
                'submit',
                '--platform',
                platform,
                '--action',
                'upload',
                '--file',
                relative(dir, file),
                ...(platform === 'android'
                    ? packageName
                        ? ['--package', packageName]
                        : []
                    : ['--wait']),
            ],
            build: build.key,
        })
    }

    const stoppingCounts = counts()
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            <Header
                path={dir}
                name={name}
                note={
                    quitting
                        ? stoppingCounts.apps + stoppingCounts.builds + stoppingCounts.uploads
                            ? `Stopping ${countText(stoppingCounts)}…`
                            : 'Closing…'
                        : null
                }
                tab={tab}
                onTab={setTab}
                onAccount={onAccount}
                inert={inert}
            />

            <SelectionGroup inert={inert}>
                {tab === 'run' ? (
                    <Box
                        flexGrow={1}
                        flexBasis={0}
                        flexDirection="row"
                        paddingX={2}
                        paddingY={1}
                        overflow="hidden"
                    >
                        {/* What runs, on the left, and the log of the one selected in it on the
                            right, with a line between them. + Run is in line with the rows of the
                            list. */}
                        <Box width={SIDE_COLUMN} flexShrink={0} flexDirection="column" gap={1}>
                            <DeviceList
                                targets={targets}
                                selected={current?.key}
                                onSelect={setSelected}
                                onStop={(key) => runner.stop(key)}
                                onStart={(key) => runner.start(runner.targets.get(key))}
                                inert={inert}
                            />
                            <Box>
                                <Button
                                    id="run"
                                    label="+ Run"
                                    variant="tinted"
                                    autoFocus
                                    inert={inert}
                                    onPress={() => setDialog('run')}
                                />
                            </Box>
                        </Box>

                        <VerticalRule marginX={2} />

                        <LogView
                            source={current?.key}
                            title={current ? targetTitle(current) : 'Logs'}
                            version={current && targetVersion(current)}
                            note={current && subtitle(current)}
                            lines={current?.lines ?? []}
                            empty={<NothingRunning onRun={() => setDialog('run')} inert={inert} />}
                            inert={inert}
                            flexGrow={1}
                        />
                    </Box>
                ) : tab === 'build' ? (
                    <BuildTable
                        builds={builds}
                        dir={dir}
                        selected={selectedBuild}
                        onSelect={setSelectedBuild}
                        building={building}
                        onCancel={(key) => builder.stop(key)}
                        onDelete={deleteBuild}
                        onInstall={askInstall}
                        onAccount={onAccount}
                        onNew={() => {
                            askApple()
                            setDialog('build')
                        }}
                        inert={inert}
                    />
                ) : (
                    <SubmitTable
                        dir={dir}
                        builds={builds}
                        submits={submits}
                        platform={submitPlatform}
                        onPlatform={setSubmitPlatform}
                        onSubmit={submit}
                        onCancel={(key) => submitter.stop(key)}
                        onLogs={onLogs}
                        onAccount={onAccount}
                        onBuild={() => setTab('build')}
                        inert={inert}
                    />
                )}
            </SelectionGroup>

            {dialog === 'run' && (
                <QuestionsDialog
                    ARGS={RUN_DIALOG_ARGS}
                    title="Run"
                    note="uno run"
                    prepare={RUN_PREPARE}
                    onSubmit={start}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog?.install && (
                <QuestionsDialog
                    ARGS={dialog.ARGS}
                    title="Run"
                    note={`uno run --build ${dialog.install.id ?? historyId(dialog.install)}`}
                    prepare={dialog.prepare}
                    onSubmit={({ device }) => install(dialog.install, device)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === 'build' && (
                <QuestionsDialog
                    ARGS={BUILD_DIALOG_ARGS}
                    title="Build"
                    note="uno build"
                    prepare={BUILD_PREPARE}
                    onSubmit={startBuild}
                    onCancel={() => setDialog(null)}
                    onLink={(to) => {
                        setDialog(null)
                        onAccount(to)
                    }}
                />
            )}
        </Box>
    )
}

// The account, over the screen in view, which stays as it is under it: Account and × close, which
// closes it, like a window, and Esc too; then its tabs, credentials, the ones uno keeps (see
// CredentialsTab), and cloud, to log in to uno Cloud, with nothing in it yet.
// dir: the folder open, whose project credentials offers to make or import a key for.
const ACCOUNT_TABS = [
    { value: 'credentials', title: 'Build Credentials' },
    { value: 'cloud', title: 'Cloud', icon: CLOUD_ICON },
]
// covered: the panel of the commands is over it, and it takes no keys nor clicks; once it closes,
// the focus goes back to × close. onModal: whether a dialog of a tab is open.
function AccountScreen({ dir, to, width: columns, height: rows, quitting, covered, onModal, onClose }) {
    const { focus } = useFocusManager()
    const [tab, setTab] = useState('credentials')
    // A dialog of a tab is open over it: Esc goes back in it, and nothing else takes keys nor clicks.
    const [modal, setModal] = useState(false)
    const inert = quitting || modal || covered
    const current = ACCOUNT_TABS.find((one) => one.value === tab)

    useEffect(() => {
        if (!quitting && !covered) focus('account-close')
    }, [covered])

    useEffect(() => {
        onModal?.(modal)
    }, [modal])

    useInput(
        (_input, key) => {
            if (key.escape) onClose()
        },
        { isActive: !inert },
    )

    return (
        <Box
            position="absolute"
            top={0}
            left={0}
            width={columns}
            height={rows}
            flexDirection="column"
            backgroundColor={theme.bg.page}
        >
            <Box flexShrink={0} flexDirection="column">
                <Box height={1} paddingX={2} justifyContent="space-between" gap={2}>
                    <Text color={theme.text.primary} bold>
                        uno
                    </Text>
                    {quitting ? (
                        <Text color={theme.highlight}>Closing…</Text>
                    ) : (
                        <Button
                            id="account-close"
                            label="× Close"
                            variant="link"
                            inert={inert}
                            onPress={onClose}
                        />
                    )}
                </Box>
                <Rule marginX={1} />
                <Tabs>
                    {ACCOUNT_TABS.map((one) => (
                        <Tab
                            key={one.value}
                            label={one.title}
                            active={tab === one.value}
                            onSelect={() => setTab(one.value)}
                            inert={inert}
                        />
                    ))}
                </Tabs>
                <Rule marginX={1} />
            </Box>
            <SelectionGroup inert={inert}>
                {tab === 'credentials' ? (
                    <CredentialsTab dir={dir} to={to} inert={inert} onModal={setModal} />
                ) : (
                    <ComingSoon key={tab} title={current.title} icon={current.icon} />
                )}
            </SelectionGroup>
        </Box>
    )
}

// The log before anything runs, which a drag selects apart from the list next to it (see
// Selectable).
function NothingRunning({ onRun, inert }) {
    return (
        <SelectionGroup>
            <Box
                flexDirection="column"
                flexGrow={1}
                alignItems="center"
                justifyContent="center"
                gap={1}
            >
                <Selectable
                    align="center"
                    lines={[{ text: 'Nothing is running', color: theme.text.secondary }]}
                />
                <Sentence
                    align="center"
                    inert={inert}
                    parts={[{ link: '+ Run', onPress: onRun }, ' starts the app']}
                />
            </Box>
        </SelectionGroup>
    )
}

// A tab with nothing in it yet: its title, under its icon when it has one, and Coming soon.
function ComingSoon({ title, icon }) {
    return (
        <Box
            flexGrow={1}
            flexBasis={0}
            flexDirection="column"
            alignItems="center"
            justifyContent="center"
            gap={1}
            overflow="hidden"
        >
            {icon && <Image src={icon} />}
            <Selectable
                align="center"
                lines={[{ text: title, color: theme.text.primary, bold: true }]}
            />
            <Selectable
                align="center"
                lines={[{ text: 'Coming soon', color: theme.text.tertiary }]}
            />
        </Box>
    )
}

// If the TUI dies without quitting, like when its window closes, what it runs dies with it.
process.on('exit', () => {
    for (const runner of Runner.all) runner.killAll()
})
for (const signal of ['SIGHUP', 'SIGTERM']) process.on(signal, () => process.exit(1))

const mouse = createMouseInput()
const app = render(
    <MouseContext.Provider value={mouse.events}>
        <SelectionProvider>
            <App />
        </SelectionProvider>
    </MouseContext.Provider>,
    // Ctrl+C quits through the App, which stops what runs first. Each frame writes only the lines
    // that changed: rewriting the whole screen, as Ink does by default, erases it first, and a
    // terminal without synchronized output, like Terminal.app, shows it blank for a moment, which
    // with a spinner going, many times a second, flickers.
    { alternateScreen: true, stdin: mouse.stdin, exitOnCtrlC: false, incrementalRendering: true },
)
mouse.enable()
app.waitUntilExit()
    .finally(mouse.disable)
    .then((result) => {
        if (result?.restart && process.connected) process.send(result)
    })
