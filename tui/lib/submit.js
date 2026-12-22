import { symbols } from './symbols.js'
// The commands, eligibility checks and table content shared by both interfaces.
import { existsSync } from 'node:fs'
import { relative } from 'node:path'
import { savedApiKeys, savedServiceAccountKeys } from '../../lib/credentials.js'
import { isProvisional } from '../../lib/app-id.js'
import { projectBundleId } from '../../lib/apple.js'
import { projectPackageName } from '../../lib/google.js'
import { builtFile, resultOf, shownPath, sizeOf, PLATFORM_NAMES } from './build.js'
import { dateText } from './events.js'
import { errorPlace, placeLink, storeKeyPlace } from './places.js'
import { canReveal, reveal } from './reveal.js'
import { theme } from './theme.js'

export function storeInfo(dir, platform) {
    const ios = platform === 'ios'
    const id = ios ? projectBundleId(dir) : projectPackageName(dir)
    return {
        appId: isProvisional(id) ? undefined : id,
        hasKey: (ios ? savedApiKeys() : savedServiceAccountKeys()).length > 0,
    }
}

export function listArgs(platform, appId) {
    return [
        'submit',
        '--platform',
        platform,
        '--action',
        'list',
        platform === 'ios' ? '--bundle-id' : '--package',
        appId,
    ]
}

// The platform is the runner key, so the two stores can upload independently.
export function startUpload(submitter, dir, build) {
    const platform = build.store
    const last = submitter.targets.get(platform)
    if (last?.command) return
    const file = builtFile(build)
    if (!file || !existsSync(file)) return
    // Runner reuses the platform target. Keep the successful builds out of
    // the pending list even when the store hasn't indexed them yet.
    const sent = last?.sent ?? new Set()
    if (last?.status === 'exited') sent.add(last.build)
    if (sent.has(build.key)) return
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
        sent,
    })
}

// The step of uno submit that waits for Apple to process the build (see commands/submit/ios.mjs).
const PROCESSING = 'Processing by Apple'

// How long what the store said holds when the tab opens again.
export const UPLOADED_FOR = 60_000

// What the build that goes to the store of a platform is doing: building, being
// uploaded, processed or cancelled, uploaded, blocked, as App Store Connect would not take it (see
// blockedBy), failed or cancelled, or ready to submit. upload is the
// last upload of the platform when it is of this build.
function stateOf(build, context) {
    const { submits } = context
    if (build.command) return { name: 'building' }
    const last = submits.find((target) => target.key === build.store)
    if (last?.sent?.has(build.key)) return { name: 'uploaded' }
    const upload = last?.build === build.key ? last : undefined
    if (upload?.command) {
        if (upload.status === 'stopping') return { name: 'cancelling', upload }
        return { name: upload.command.step === PROCESSING ? 'processing' : 'uploading', upload }
    }
    if (upload?.status === 'exited') return { name: 'uploaded', upload }
    const blocked = blockedBy(build, context)
    if (blocked) return { name: 'blocked', upload, reason: blocked }
    // Until the store says what it has, it is not known whether it would take it.
    if (!upload) return { name: context.checking ? 'checking' : 'ready' }
    return { name: upload.status === 'failed' ? 'failed' : 'cancelled', upload }
}

// Whether a version, like 1.10.0, is greater than or the same as another, like 1.9.2, number by number.
function atLeast(version, other) {
    const a = version.split('.').map(Number)
    const b = other.split('.').map(Number)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
    }
    return true
}

// Why the store would not take a build, as what to do instead, from what it has (see
// useUploaded): on iOS, a version of the App Store approved or released that is the same as its own
// or greater, which closes its version for new builds, or its build number for its version, which
// App Store Connect takes once; on Android, its build number, the versionCode, which Google Play
// takes once for the app, whatever the version. Undefined when it would, or before the store has said.
function blockedBy(build, { uploaded, versionCodes }) {
    const data = resultOf(build)
    if (build.store === 'android') {
        return versionCodes?.some((code) => String(code) === String(data?.buildNumber))
            ? 'raise build'
            : undefined
    }
    if (build.store !== 'ios' || !uploaded || !data?.version) return undefined
    const closed = uploaded.find(
        (one) =>
            one.appStore &&
            [...APPROVED, ...RELEASED].includes(one.appStore.state) &&
            atLeast(one.appStore.version, data.version),
    )
    if (closed) return 'raise "version" and "build"'
    if (
        uploaded.some(
            (one) =>
                one.version === data.version &&
                String(one.buildNumber) === String(data.buildNumber),
        )
    )
        return 'raise "build"'
    return undefined
}

// The builds that are pending on a platform, newest first, of the session and of the history of the
// project (see lib/builds.js): those that go to its store, while they build or once built, as long
// as their file is there, and until they are uploaded in the session, which the store has then (see
// SubmitTable). A build that failed or was cancelled is not one.
export function pendingBuilds(builds, platform, context) {
    return builds
        .filter((one) => one.store === platform && (one.command || one.status === 'exited'))
        .filter((one) => one.command || existsSync(builtFile(one) ?? ''))
        .filter((one) => stateOf(one, context).name !== 'uploaded')
        .reverse()
}

// What the row of a pending build shows: its mark, its status and its colour, its version and its
// build number, and its
// second row, which is its file, with its size, the step of what it is doing, or why the upload
// failed.
export function pendingRow(build, context) {
    const { dir } = context
    const state = stateOf(build, context)
    const command = state.upload?.commands?.at(-1)
    const data = resultOf(build)
    const file = builtFile(build)
    const shownFile = file
        ? { file, path: shownPath(dir, file), size: sizeOf(data, file) }
        : { text: '' }
    const spinning = (status, step) => ({
        mark: { symbol: '', color: theme.highlight },
        status,
        color: theme.highlight,
        second: { text: step ?? '', color: theme.text.secondary },
    })
    const shown = (() => {
        switch (state.name) {
            case 'building':
                return spinning(`Building${symbols.pending}`, build.command.step)
            case 'uploading':
                return spinning(`Uploading${symbols.pending}`, command?.step)
            case 'processing':
                return spinning(
                    `Processing${symbols.pending}`,
                    'Apple is processing it, which takes up to half an hour',
                )
            case 'cancelling':
                return spinning(`Cancelling${symbols.pending}`, command?.step)
            case 'checking':
                return { ...spinning(`Checking${symbols.pending}`), color: theme.text.secondary, second: shownFile }
            case 'failed':
                return {
                    mark: { symbol: symbols.failure, color: theme.status.danger },
                    status: 'Failed',
                    color: theme.status.danger,
                    second: {
                        text: command?.error?.message ?? command?.failure ?? '',
                        color: theme.status.danger,
                        link: placeLink(errorPlace(command?.error), context.onAccount),
                    },
                }
            case 'cancelled':
                return {
                    mark: { symbol: symbols.dot, color: theme.text.disabled },
                    status: 'Cancelled',
                    color: theme.text.tertiary,
                    second: shownFile,
                }
            case 'blocked':
                return {
                    mark: { symbol: symbols.dot, color: theme.highlight },
                    status: `Can't submit: ${state.reason} in uno.config.json`,
                    compactStatus: `Can't submit: ${state.reason}`,
                    color: theme.highlight,
                    second: shownFile,
                }
            default:
                return {
                    mark: { symbol: symbols.dot, color: theme.brand.text },
                    status: 'Ready',
                    color: theme.text.primary,
                    second: shownFile,
                }
        }
    })()
    return {
        mark: shown.mark,
        compactStatus: shown.compactStatus,
        cells: {
            status: shown.status,
            version: data?.version ?? '—',
            build: data?.buildNumber ?? '—',
            action: '',
        },
        colors: { status: shown.color, version: theme.text.secondary, build: theme.text.secondary },
        second: shown.second,
    }
}

// The actions of a pending build: in its column on the right of its first row, Submit, a tinted
// button like + Build, disabled while another build of the platform uploads, or while the store has
// not said what it has, which says whether it would take it (see blockedBy), which uploads an .ipa to App Store Connect with a team key that uno keeps, or
// an .aab to a track of Google Play with the key of a Google service account, ready, or again after
// it failed or was cancelled, but not when the store would not take it, which its status says
// instead (see rowOf), and Cancel while it uploads, a danger button like Remove; and on the right of
// its second row Import API key (.p8), or Import service account key, instead of Submit, which opens the
// credentials of the account, when uno keeps none, and Log, which opens the last command of the
// build while it builds, and then that of its upload, in the panel of the session. reveal: the link
// of its file (see PathLink), once built.
export function pendingActions(build, context) {
    const { hasKey, onSubmit, onCancel, onLogs, onAccount } = context
    const state = stateOf(build, context)
    const last = (state.name === 'building' ? build : state.upload)?.commands?.at(-1)
    const log = last && { label: 'Log', onPress: () => onLogs(last.id) }
    if (state.name === 'building') return { log }
    if (['uploading', 'processing', 'cancelling'].includes(state.name))
        return {
            action: {
                label: 'Cancel',
                variant: 'danger',
                disabled: state.name === 'cancelling',
                onPress: () => onCancel(build.store),
            },
            log,
        }
    const file = builtFile(build)
    const submits = state.name !== 'blocked'
    // One upload of each platform at a time (see ProjectScreen).
    const busy = context.submits.some((target) => target.key === build.store && target.command)
    const keyLabel = build.store === 'ios' ? 'Import API key (.p8)' : 'Import service account key'
    return {
        reveal: file && canReveal() && { onPress: () => reveal(file) },
        action: submits &&
            hasKey && {
                label: 'Submit',
                variant: 'tinted',
                disabled: busy || context.checking,
                onPress: () => onSubmit(build),
            },
        key: submits &&
            !hasKey && { label: keyLabel, onPress: () => onAccount(storeKeyPlace(build.store)) },
        log,
    }
}

// Where a build that App Store Connect has is, as the status of its row and the colour of its mark:
// processed by Apple, or not taken; for the App Store, in review, approved, released or rejected;
// else expired, with a red dot, waiting for its export compliance, or in TestFlight. reason: why it went wrong, for
// the ones that did, which App Store Connect, which the version links to, says more of.
const IN_REVIEW = [
    'WAITING_FOR_REVIEW',
    'IN_REVIEW',
    'READY_FOR_REVIEW',
    'WAITING_FOR_EXPORT_COMPLIANCE',
]
const APPROVED = [
    'ACCEPTED',
    'PENDING_APPLE_RELEASE',
    'PENDING_DEVELOPER_RELEASE',
    'PROCESSING_FOR_DISTRIBUTION',
]
const RELEASED = ['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE']
const REJECTED = ['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']
function uploadedState(build) {
    const dot = (color) => ({ symbol: symbols.dot, color })
    const done = { symbol: symbols.success, color: theme.status.success }
    const store = build.appStore?.state
    const failed = { symbol: symbols.failure, color: theme.status.danger }
    if (build.processing === 'PROCESSING')
        return { mark: dot(theme.highlight), status: 'Processing' }
    if (build.processing === 'FAILED' || build.processing === 'INVALID')
        return {
            mark: failed,
            status: 'Invalid',
            reason: 'Apple did not take it: App Store Connect says why',
        }
    if (RELEASED.includes(store)) return { mark: done, status: 'Released' }
    if (APPROVED.includes(store)) return { mark: done, status: 'Approved' }
    if (IN_REVIEW.includes(store)) return { mark: dot(theme.highlight), status: 'In review' }
    if (REJECTED.includes(store))
        return {
            mark: failed,
            status: 'Rejected',
            reason: 'Rejected in review: App Store Connect says why',
        }
    if (build.expired) return { mark: dot(theme.status.danger), status: 'Expired' }
    if (build.testflight?.internal === 'MISSING_EXPORT_COMPLIANCE')
        return {
            mark: dot(theme.highlight),
            status: 'No compliance',
            reason: 'TestFlight waits for its export compliance',
        }
    return { mark: done, status: 'In TestFlight' }
}

// What the rows of a build that App Store Connect has show: its status, in bold, its version, which
// is a link to it there (see ACTIONS), and its build number; and under them why it went
// wrong, for one that did, or else when it was uploaded.
export function uploadedRow(build) {
    const state = uploadedState(build)
    return {
        mark: state.mark,
        cells: {
            status: state.status,
            version: build.version ?? '—',
            build: build.buildNumber,
            action: '',
        },
        colors: { status: theme.text.primary, build: theme.text.secondary },
        bold: ['status'],
        second: state.reason
            ? { text: state.reason, color: theme.highlight }
            : {
                  text: build.uploaded ? `Uploaded ${dateText(build.uploaded)}` : '',
                  color: theme.text.tertiary,
              },
    }
}

// The tracks of Google Play, as the Play Console names them; one of its own goes by its name.
const TRACKS = {
    production: 'Production',
    beta: 'Open testing',
    alpha: 'Closed testing',
    internal: 'Internal testing',
}

// Where a release of Google Play is, as the status of its row and the colour of its mark: released
// to everyone of its track, in production or in testing, rolling out to some of them, halted, or a
// draft, which nobody gets until it is sent from the Play Console.
function releaseState(release) {
    const dot = (color) => ({ symbol: symbols.dot, color })
    const done = { symbol: symbols.success, color: theme.status.success }
    switch (release.status) {
        case 'completed':
            return {
                mark: done,
                status: release.track === 'production' ? 'Released' : 'In testing',
            }
        case 'inProgress':
            return { mark: dot(theme.highlight), status: 'Rolling out' }
        case 'halted':
            return { mark: dot(theme.status.danger), status: 'Halted' }
        case 'draft':
            return { mark: dot(theme.text.disabled), status: 'Draft' }
        default:
            return { mark: dot(theme.text.disabled), status: release.status ?? '—' }
    }
}

// What the rows of a release of Google Play show, like those of a build of App Store Connect (see
// uploadedRow): its status, in bold, its version, the versionName that its name has after its
// version code, as the Play Console names it, like 7 (1.1.0), or else its name, and its version
// codes; and under them its track, with the share of its users it reaches while it rolls out.
export function releaseRow(release) {
    const state = releaseState(release)
    const share =
        release.userFraction != null && release.status !== 'completed'
            ? ` · ${Math.round(release.userFraction * 100)}% of users`
            : ''
    return {
        mark: state.mark,
        cells: {
            status: state.status,
            version: release.name?.match(/^\d+ \((.+)\)$/)?.[1] ?? release.name ?? '—',
            build: release.versionCodes.join(', ') || '—',
            action: '',
        },
        colors: { status: theme.text.primary, build: theme.text.secondary },
        bold: ['status'],
        second: {
            text: `${TRACKS[release.track] ?? release.track}${share}`,
            color: theme.text.tertiary,
        },
    }
}
