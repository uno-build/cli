import { symbols } from './symbols.js'
// Build choices and commands for the TUI.
import { realpathSync, statSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { keystoreOpens, keystorePassword } from '../../commands/build/android/sign.mjs'
import { ARGS as BUILD_ARGS, IOS_DEVICE_DISTRIBUTIONS, MAC_DISTRIBUTIONS, forDeveloperId, forMacStore } from '../../commands/build/args.mjs'
import { P12_PASSWORD_ARG, asFlags as buildFlags } from '../../commands/build/ios/args.mjs'
import { developerIds, storeTeams } from '../../commands/build/macos/sign.mjs'
import { apiKeyOptions, profileCertificateOptions } from '../../commands/credentials/args.mjs'
import { toOptions } from '../../lib/args.js'
import { DISTRIBUTIONS, IDENTITY_KINDS } from '../../lib/apple.js'
import { tildePath } from './paths.js'
import { buildArtifact, dateText, formatBytes } from './events.js'
import { PLACES } from './places.js'
import {
    IOS_DISTRIBUTIONS,
    savedApiKeys,
    savedCertificates,
    savedKeystore,
    savedProfile,
} from '../../lib/credentials.js'
import { projectConfig } from '../../lib/projects.js'
import { appIdArg } from './app-id.js'
import { API_KEY, API_KEY_ARGS, CERTIFICATE_ARGS, MAC_CERTIFICATE, developerIdArgs, importCredential } from './credentials.js'

// What to build for the answers of the build dialog, as a target of the runner: "uno build" with
// every answer as a flag, so it asks nothing. Each build has a row of its own, apart from the ones
// before it, also of the same options: it is not run again. type is what it builds, as the table of
// the builds shows it: for iOS, the distribution, and for Android, the format, not how it is signed,
// which its command says, nor that it is a release build, which every build of the TUI is, signed.
// store is the platform of a build that goes to a store, which the tab of Submit has (see
// SubmitTable): one for the App Store on iOS, and an AAB on Android, which the TUI always signs.
export const PLATFORM_NAMES = { ios: 'iOS', android: 'Android', macos: 'macOS', web: 'Web' }
const DISTRIBUTION_NAMES = Object.fromEntries(IOS_DEVICE_DISTRIBUTIONS.map(({ value, label }) => [value, label]))

function buildDetail({ platform, target, configuration, distribution, signing, format }) {
    if (platform === 'ios') {
        const debug = configuration === 'debug' ? ', debug' : ''
        if (target === 'simulator') return `Simulator${debug}`
        // Built unsigned on the command line, for no distribution yet.
        if (signing === 'unsigned') return `Unsigned${debug}`
        return `${DISTRIBUTION_NAMES[distribution] ?? 'Unsigned'}${debug}`
    }
    if (platform === 'android') return format?.toUpperCase() ?? '—'
    if (platform === 'macos') {
        const mode = distribution ?? (signing === 'developer-id' ? 'developer-id' : 'local')
        const { label } = MAC_DISTRIBUTIONS.find((option) => option.value === mode)
        return configuration === 'debug' ? `${label}, debug` : label
    }
    return 'Site'
}

// A build of the history of the project (see lib/builds.js), as a row of the table of the builds, like
// the targets of the builder: built or failed, with its manifest as its result, and its error, but
// without commands, whose logs the TUI does not keep. store, as buildTarget gives it, for an .ipa for
// the App Store or a signed .aab, which the tab of Submit uploads.
export function historyBuild(manifest) {
    const store =
        manifest.status === 'built' &&
        ((manifest.platform === 'ios' && manifest.distribution === 'app-store' && manifest.ipa) ||
            (manifest.platform === 'android' && manifest.signing === 'keystore' && manifest.aab))
    return {
        store: store ? manifest.platform : undefined,
        key: `history:${manifest.id}`,
        id: manifest.id,
        created: manifest.created,
        status: manifest.status === 'built' ? 'exited' : 'failed',
        label: PLATFORM_NAMES[manifest.platform] ?? manifest.platform,
        type: buildDetail(manifest),
        ...(manifest.status === 'built' ? { result: manifest } : { error: manifest.error }),
    }
}

// The id of the build of the history that a build of the session made: in its result, or in its
// error when it failed and stayed.
export function historyId(build) {
    const last = build.commands?.findLast((command) => command.args[0] === 'build')
    return last?.result?.id ?? last?.error?.id
}

// The last command of a build that ran "uno <name>", like build.
export const commandOf = (build, name) =>
    build.commands?.findLast((command) => command.args[0] === name)

// The result of a build, once built: the one of its command, or, for one of the history, of its manifest.
export function resultOf(build) {
    if (build.result) return build.result
    const built = commandOf(build, 'build')
    return built?.gotResult ? built.result : null
}

// The file to reveal in the build history.
export function builtFile(build) {
    const data = resultOf(build)
    return data && buildArtifact(data)
}

// The size of a file, or null for a folder, like an .app or the site of the web, or one gone.
const sizes = new WeakMap()
export function sizeOf(data, file) {
    if (!sizes.has(data)) {
        let size = null
        try {
            const stat = statSync(file)
            if (stat.isFile()) size = formatBytes(stat.size)
        } catch {
            // Moved or deleted since.
        }
        sizes.set(data, size)
    }
    return sizes.get(data)
}

// A file as short as it reads from the folder of the project, or else whole, from ~.
export function shownPath(dir, file) {
    let inside = relative(dir, file)
    // A child process may report a canonical path even when the project was
    // opened via a symlink, for example /tmp on macOS.
    if (inside.startsWith('..')) {
        try {
            inside = relative(realpathSync(dir), file)
        } catch {
            // The project folder may have moved during a build.
        }
    }
    return inside && !inside.startsWith('..') ? inside : tildePath(file)
}

// A build completed in this session may also have a manifest on disk. Keep
// its live row so the original commands, step and diagnostics remain available.
export function mergeBuilds(history, sessionBuilds) {
    const made = new Set(sessionBuilds.map(historyId).filter(Boolean))
    const past = history
        .filter((manifest) => !made.has(manifest.id))
        .reverse()
        .map(historyBuild)
    return [...past, ...sessionBuilds]
}

// Keep project paths and Apple's answers local to the project. execute runs
// ancillary commands such as listing profiles and registering an app id.
export function createBuildWorkflow(dir, execute) {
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
    function buildTarget(asked) {
        const { platform, ...given } = asked
        const making = given.signing === 'create' || given.signing === 'import'
        const answers = making
            ? { ...given, signing: platform === 'android' ? 'project' : 'managed' }
            : given
        const flags = Object.fromEntries(
            Object.entries(answers).filter(
                ([name]) =>
                    Object.hasOwn(BUILD_ARGS, name) &&
                    !(making && name === 'keystore'),
            ),
        )
        const env = Object.fromEntries(
            Object.entries(SECRETS)
                .filter(([name]) => answers[name] !== undefined)
                .map(([name, variable]) => [variable, answers[name]]),
        )
        const type = buildDetail({ platform, ...answers })
        let before = []
        if (forDeveloperId(asked)) {
            if (given.notarize && !['skip', 'profile'].includes(given.notarize))
                flags['notary-issuer-id'] = given.notarize
        } else if (forMacStore(asked) && making) {
            const issuer = given['mac-issuer-id'] ?? given.team
            before.push([...MAC_CERTIFICATE, '--action', 'ensure', '--issuer-id', issuer])
            flags.team = signingTeam(asked)
        } else if (platform === 'ios') {
            before = iosCredentialsFirst(given)
        } else if (given.signing === 'create') {
            before.push([...ANDROID_KEYSTORE, 'create'])
        } else if (given.signing === 'import') {
            before.push([...ANDROID_KEYSTORE, 'import', '--file', resolve(dir, given.keystore)])
        }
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
            before,
        }
    }

    // Register the app ID with the team that will sign the build.
    function signingTeam(given) {
        if (forMacStore(given)) {
            if (given.signing === 'managed' || given.signing === 'keychain') return given.team
            const issuer = given['mac-issuer-id'] ?? given.team
            return savedApiKeys().find((key) => key.issuerId === issuer)?.team ?? issuer
        }
        if (given.signing === 'team') return given.team
        if (given.certificate)
            return savedCertificates().find((certificate) => certificate.id === given.certificate)
                ?.team
        return savedApiKeys().find((key) => key.issuerId === given['issuer-id'])?.team ?? undefined
    }

    // What uno credentials does before an iOS build of a project without a profile for its
    // distribution: create one, with the certificate given, or with a new one
    // of its kind, made first with the team key given, which is then the only one of its kind that
    // uno keeps, which the profile and the build take.
    const IOS_CREDENTIALS = ['credentials', '--platform', 'ios', '--type']
    function iosCredentialsFirst(given) {
        const id = projectConfig(dir)?.id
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
            args.platform === 'android' &&
            (args.signing === 'import' || args.signing === 'keystore'),
    }
    const KEYSTORE_PASSWORD_ARG = {
        badge: 'password',
        description: 'What is the password of the keystore?',
        default: '',
        secret: true,
        ask: (args) =>
            keystoreOpens(
                resolve(dir, args.keystore),
                keystorePassword(resolve(dir, args.keystore)),
            ) !== true,
        validate: (value, args) =>
            keystoreOpens(resolve(dir, args.keystore), value) === false
                ? `Wrong password for ${args.keystore}`
                : true,
        when: (args) => Boolean(args.keystore),
    }

    // The questions of the build dialog: those of uno build, and after the .p12 and the keystore their
    // passwords, which only the TUI asks.
    const AFTER = {
        signing: [
            ['issuer-id', ISSUER_ARG],
            ...Object.entries(developerIdArgs(execute, (args) => forDeveloperId(args) && args.signing === 'create', prepared)),
            ['p12', { ...CERTIFICATE_ARGS.file, when: importingDeveloperId }],
            ['password', {
                ...CERTIFICATE_ARGS.password,
                when: importingDeveloperId,
                ask: (args) => CERTIFICATE_ARGS.password.ask({ file: args.p12 }),
                validate: (value, args) => CERTIFICATE_ARGS.password.validate(value, { file: args.p12 }),
            }],
            ['save-p12', {
                badge: 'save',
                description: 'Save this Developer ID Application certificate in uno?',
                options: [{ value: 'save', label: 'Save and continue' }],
                when: importingDeveloperId,
                backTo: 'signing',
                confirm: {
                    text: 'Importing the Developer ID certificate',
                    async run(_, answers) {
                        const { args, env } = importCredential(MAC_CERTIFICATE, { ...answers, file: answers.p12 })
                        const { data } = await execute([...args, '--kind', 'developer-id'], env)
                        await prepared(data)
                    },
                },
            }],
        ],
        'developer-id': [['notarize', {
            badge: 'notarize',
            description: 'Submit the signed DMG to Apple for notarization?',
            default: 'skip',
            when: forDeveloperId,
            warning: (args) => notaryKeys(args).length ? undefined : {
                parts: ['To notarize with uno, import the signing team’s ',
                    { link: PLACES.appStoreConnectKey.label, to: PLACES.appStoreConnectKey }],
            },
            options: (args) => [
                { value: 'skip', label: 'Skip notarization' },
                ...notaryKeys(args),
                { value: 'profile', label: 'Keychain profile', hint: '(notarytool)' },
            ],
        }]],
        team: [
            ['file', { ...API_KEY_ARGS.file, when: importingMacKey }],
            ['key-id', { ...API_KEY_ARGS['key-id'], when: importingMacKey }],
            ['mac-issuer-id', {
                ...API_KEY_ARGS['issuer-id'],
                when: importingMacKey,
                confirm: {
                    text: 'Checking the team key with Apple and saving it',
                    async run(issuer, answers) {
                        const { args } = importCredential(API_KEY, { ...answers, 'issuer-id': issuer })
                        await execute(args)
                    },
                },
            }],
        ],
        'identity-p12': [['identity-password', P12_PASSWORD_ARG]],
        keystore: [['keystore-password', KEYSTORE_PASSWORD_ARG]],
    }
    // The keystore of the project open, which a release build of Android signs with: { id, keystore },
    // keystore being what uno credentials keeps of it (see lib/credentials.js), or undefined.
    function projectKeystore() {
        const id = projectConfig(dir)?.id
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
    const ANDROID_KEYSTORE = [
        'credentials',
        '--platform',
        'android',
        '--type',
        'keystore',
        '--action',
    ]
    const SIGNING_ARG = {
        ...BUILD_ARGS.signing,
        ask: (args) => {
            if (args.platform !== 'android') return true
            const { id, keystore } = projectKeystore()
            return Boolean(id) && !keystore
        },
        options: (args) => {
            if (forDeveloperId(args)) return developerSigningOptions()
            if (forMacStore(args)) return macSigningOptions()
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
                    const sha = `${keystore.sha256.split(':').slice(0, 4).join(':')}${symbols.pending}`
                    return [
                        {
                            ...option,
                            hint: `(expires ${dateText(keystore.expires, { time: false })} · ${sha})`,
                        },
                    ]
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
            projectConfig(dir)?.id &&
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
            if (forDeveloperId(args)) return developerSigningOptions()[0].value
            if (forMacStore(args)) return macSigningOptions()[0].value
            const way = BUILD_ARGS.signing.default(args, given)
            if (args.platform === 'ios') {
                if (way === 'team') return way
                return (
                    iosSigningOptions([{ value: 'managed' }], args.distribution)[0]?.value ?? 'team'
                )
            }
            if (args.platform !== 'android') return way
            const { id, keystore } = projectKeystore()
            return keystore ? 'project' : id ? 'create' : 'keystore'
        },
    }

    // The profile of the project open for a distribution of iOS, as uno credentials keeps it (see
    // lib/credentials.js), or undefined.
    function projectProfile(distribution) {
        const id = projectConfig(dir)?.id
        return id ? savedProfile(id, distribution) : undefined
    }

    // The signing of an iOS build for a distribution, as the TUI asks it: Project credentials with the
    // profile of the project, by when it expires; or, when the project has none, Create the profile,
    // with Apple, when uno keeps a team key, and with a certificate of its kind, which it makes too when
    // it keeps none, which uno credentials does for the project before the build; without a team key,
    // neither, and Xcode team signs it. A project without an id has Project credentials, which says so.
    // A profile of its own is imported in Credentials, with the .p12 of its certificate.
    function iosSigningOptions(options, distribution) {
        const id = projectConfig(dir)?.id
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
    function askApple(platform = 'ios') {
        const id = projectConfig(dir)?.id
        appleSays = new Map()
        certificateStatus = new Map()
        const hasCertificates = savedCertificates(platform).length > 0
        const certificates =
            hasCertificates
                ? execute([
                      'credentials',
                      '--platform',
                      platform,
                      '--type',
                      'certificate',
                      '--action',
                      'list',
                  ])
                      .then(({ data }) => {
                          certificateStatus = new Map(
                              data.certificates.map((certificate) => [
                                  certificate.id,
                                  certificate.status,
                              ]),
                          )
                      })
                      .catch(() => {})
                : Promise.resolve()
        const profiles =
            platform === 'ios' && id && IOS_DISTRIBUTIONS.some((distribution) => savedProfile(id, distribution))
                ? execute([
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
        const keys = platform === 'macos' && !hasCertificates && savedApiKeys().some((key) => !key.team)
            ? execute([...API_KEY, '--action', 'list']).catch(() => {})
            : Promise.resolve()
        asking = Promise.all([profiles, certificates, keys])
    }
    const BUILD_PREPARE = {
        signing: {
            text: 'Asking Apple about the profiles and certificates',
            async run() {
                if (!asking) return
                let timer
                try {
                    await Promise.race([
                        asking,
                        new Promise((resolve) => {
                            timer = setTimeout(resolve, ASK_APPLE_FOR)
                        }),
                    ])
                } finally {
                    clearTimeout(timer)
                }
            },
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
            return again(
                `The ${name} profile expired on ${dateText(profile.expires, { time: false })}`,
            )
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
        return holder.length > HOLDER_WIDTH
            ? `${holder.slice(0, HOLDER_WIDTH - symbols.pending.length).trimEnd()}${symbols.pending}`
            : holder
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
            args.profile || args.signing === 'create'
                ? undefined
                : projectProfile(args.distribution)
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
                    certificate.appleId ?? `${certificate.sha1.slice(0, 8)}${symbols.pending}`,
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

    // A Mac build starts local. iOS starts on App Store and leaves Enterprise to the CLI.
    const DISTRIBUTION_ARG = {
        ...BUILD_ARGS.distribution,
        options: (args) =>
            args.platform === 'macos'
                ? MAC_DISTRIBUTIONS
                : IOS_DEVICE_DISTRIBUTIONS.filter((option) => option.value !== 'enterprise'),
        default: (args) => args.platform === 'macos' ? 'local' : 'app-store',
    }

    // The variant of an Android build, which the TUI never asks: release, like an iOS build, since a
    // debug APK is what uno run makes. On the command line it is debug unless --release.
    const RELEASE_ARG = { ...BUILD_ARGS.release, default: true, ask: false }

    let preparedIdentity
    async function prepared(certificate) {
        preparedIdentity = { value: certificate.sha1, label: certificate.name, team: certificate.team }
        // This may be the first certificate Apple can use to identify a previously unknown team.
        if (savedApiKeys().some((key) => !key.team))
            await execute([...API_KEY, '--action', 'list']).catch(() => {})
    }

    function importingDeveloperId(args) {
        return forDeveloperId(args) && args.signing === 'import'
    }

    function directIdentities({ signing }) {
        if (signing === 'create' || signing === 'import') return [preparedIdentity]
        if (signing === 'managed') return developerIds('managed', macCertificates())
        return developerIds('keychain')
    }

    function notaryKeys(args) {
        const team = directIdentities(args).find((item) => item.value === args['developer-id'])?.team
        return savedApiKeys().filter((key) => team && key.team === team).map((key) => ({
            value: key.issuerId, label: 'uno team key', hint: `(${key.keyId} · ${team})`,
        }))
    }

    function developerSigningOptions() {
        const options = []
        const managed = directIdentities({ signing: 'managed' })
        if (managed.length)
            options.push({ value: 'managed', label: 'uno credentials', hint: managed.length === 1 ? managed[0].team : undefined })
        options.push({ value: 'create', label: 'Create Developer ID Application', hint: '(Apple portal)' })
        options.push({ value: 'import', label: 'Import a .p12' })
        const keychain = directIdentities({ signing: 'keychain' })
        if (keychain.length)
            options.push({ value: 'keychain', label: 'Keychain', hint: keychain.length === 1 ? keychain[0].team : '(on this Mac)' })
        return options
    }

    function macCertificates() {
        return savedCertificates('macos').map((item) => ({
            ...item, status: certificateStatus.get(item.id),
        }))
    }

    function unoMacTeams() {
        return storeTeams({ signing: 'managed', certificates: macCertificates(), prepare: true })
    }

    function macTeams(signing) {
        if (signing === 'keychain') return storeTeams({ signing })
        return unoMacTeams().filter((team) => Boolean(team.create) === (signing === 'create'))
    }

    function macSigningOptions() {
        const teams = unoMacTeams()
        const options = []
        if (teams.some((team) => !team.create))
            options.push({ value: 'managed', label: 'uno credentials', hint: '(app and installer)' })
        if (teams.some((team) => team.create))
            options.push({ value: 'create', label: 'Create Mac App Store certificates', hint: '(only missing certificates)' })
        if (!teams.length)
            options.push({ value: 'import', label: 'Create Mac App Store certificates', hint: '(import a team key)' })
        options.push({ value: 'keychain', label: 'Keychain', hint: '(use certificates on this Mac)' })
        return options
    }

    function importingMacKey(args) {
        return forMacStore(args) && args.signing === 'import'
    }

    const TEAM_ARG = {
        ...BUILD_ARGS.team,
        when: (args) => BUILD_ARGS.team.when(args) && !importingMacKey(args),
        ask: (args) => !forMacStore(args) || macTeams(args.signing).length > 1,
        default: (args) => forMacStore(args) ? macTeams(args.signing)[0].value : BUILD_ARGS.team.default(args),
        options: (args) => forMacStore(args) ? macTeams(args.signing) : BUILD_ARGS.team.options(args),
    }

    // Signed iOS device builds, the Mac App Store and Google Play need a final app ID.
    const APP_ID_ARG = appIdArg(
        (args) =>
            (args.platform === 'ios' &&
                args.target !== 'simulator' &&
                args.signing !== 'unsigned') ||
            forMacStore(args) ||
            (args.platform === 'android' && args.format === 'aab'),
        { dir, execute, team: (args) => (args.platform === 'android' ? undefined : signingTeam(args)) },
    )

    // The format of an Android build, as the TUI asks it: AAB by default, since a release build is
    // mostly to publish on Google Play. On the command line it is APK unless --format aab.
    const FORMAT_ARG = { ...BUILD_ARGS.format, default: 'aab' }

    const BUILD_DIALOG_ARGS = Object.fromEntries(
        Object.entries({
            ...BUILD_ARGS,
            distribution: DISTRIBUTION_ARG,
            'developer-id': {
                ...BUILD_ARGS['developer-id'],
                description: 'Which Developer ID Application identity should sign it?',
                options: directIdentities,
                ask: (args) => directIdentities(args).length !== 1,
                default: (args) => directIdentities(args)[0]?.value,
            },
            'notary-profile': {
                ...BUILD_ARGS['notary-profile'],
                description: 'Which notarytool keychain profile?',
                required: true,
                when: (args) => forDeveloperId(args) && args.notarize === 'profile',
            },
            'notary-issuer-id': { ...BUILD_ARGS['notary-issuer-id'], ask: false },
            team: TEAM_ARG,
            release: RELEASE_ARG,
            format: FORMAT_ARG,
            signing: SIGNING_ARG,
            certificate: CERTIFICATE_ARG,
            keystore: KEYSTORE_ARG,
            'app-id': APP_ID_ARG,
        }).flatMap(([name, arg]) => [[name, arg], ...(AFTER[name] ?? [])]),
    )

    return { args: BUILD_DIALOG_ARGS, prepare: BUILD_PREPARE, askApple, buildTarget }
}
