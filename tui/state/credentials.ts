import { symbols } from '../lib/symbols.js'
import { apiKeyOptions } from '../../commands/credentials/args.mjs'
import { keptCertificates } from '../../commands/credentials/ios/certificate.mjs'
import { keptProfiles } from '../../commands/credentials/ios/profile.mjs'
import { savedApiKeys, savedKeystores, savedServiceAccountKeys } from '../../lib/credentials.js'
import {
    API_KEY,
    API_KEY_ARGS,
    CERTIFICATE,
    CERTIFICATE_ARGS,
    IMPORT_ARGS,
    KEYSTORE,
    PROFILE,
    SERVICE_ACCOUNT_KEY,
    SERVICE_ACCOUNT_KEY_ARGS,
    certificateTeams,
    creatableDistributions,
    createCertificateArgs,
    createProfileArgs,
    exportArgs,
    freeDistributions,
    importCredential,
    importProfileArgs,
    profileProjects,
    projectRows,
    removeApiKeyArgs,
    removeArgs,
    removeCertificateArgs,
    removeProfileArgs,
    removeServiceKeyArgs,
    retryApiKeyArgs,
    staleNote,
} from '../lib/credentials.js'
import { PLACES } from '../lib/places.js'
import type { Navigation, Platform } from './navigation.ts'
import type { Project } from './project.ts'
import { createQuestions, type Answers, type Form } from './questions.ts'

const sections = {
    profiles: {
        command: PROFILE,
        name: 'provisioning profile',
        read: () => keptProfiles(undefined),
    },
    certificates: { command: CERTIFICATE, name: 'certificate', read: () => keptCertificates('apple') },
    apiKeys: { command: API_KEY, name: 'App Store Connect API key', read: savedApiKeys },
    keystores: {
        command: KEYSTORE,
        name: 'keystore',
        read: () =>
            savedKeystores(undefined).map(
                ({ id, project, expires, sha256 }: Credential & { project: string }) => ({
                    id,
                    project,
                    expires,
                    sha256,
                }),
            ),
    },
    serviceAccountKeys: {
        command: SERVICE_ACCOUNT_KEY,
        name: 'Google service account key',
        read: savedServiceAccountKeys,
    },
}
export type Section = keyof typeof sections
export function sectionOf(nav: Navigation): Section {
    if (nav.platform === 'android')
        return nav.section === 'projects' ? 'keystores' : 'serviceAccountKeys'
    if (nav.section === 'projects') return 'profiles'
    return nav.section === 'certificates' ? 'certificates' : 'apiKeys'
}

export interface Credential {
    id: string
    name?: string
    kind?: string
    expires?: string
    created?: string
    team?: string
    status?: string
    appleId?: string
    distribution?: string
    devices?: string[]
    certificate?: string
    certificateStatus?: string
    certificateAppleId?: string
    sha1?: string
    sha256?: string
    email?: string
    keyId?: string
    issuerId?: string
    clientId?: string
    projectId?: string
}
interface Owner {
    id?: string
    name: string
    path?: string
    key?: { profiles?: Credential[] }
}
export interface Entry {
    owner?: Owner
    item?: Credential
    team?: { id: string; name?: string }
}

function entries(section: Section, data: Credential[], dir: string): Entry[] {
    if (section === 'profiles') {
        return profileProjects(data, dir).flatMap((owner: Owner) => {
            const rows: Entry[] = (owner.key?.profiles ?? []).map((item) => ({ owner, item }))
            if (!owner.id || freeDistributions(owner).length) rows.push({ owner })
            return rows
        })
    }
    if (section === 'keystores')
        return projectRows(data, dir).map((owner) => ({ owner, item: owner.key }))
    if (section === 'certificates')
        return certificateTeams(data).flatMap((team) =>
            team.certificates.map((item: Credential) => ({ item, team })),
        )
    return data.map((item) => ({ item }))
}

interface Exported {
    file: string
    passwordFile?: string
    issuerId?: string
}
interface Notice {
    text: string
    error?: boolean
    hint?: string
    place?: typeof PLACES.appleCertificates
    exported?: Exported
}
type Action = 'create' | 'import' | 'export' | 'remove'

export function createCredentials(project: Project, nav: Navigation) {
    const { dir, redraw } = project
    const questions = createQuestions(project, nav)
    let current: Section | undefined
    let rows: Entry[] = []
    let query: AbortController | undefined
    let operation: AbortController | undefined
    let busy = ''
    let message: Notice | undefined
    let note: string | undefined
    let closed = false

    function failure(error: unknown): Notice {
        const cause = error instanceof Error ? error.cause : undefined
        return {
            text: error instanceof Error ? error.message : String(error),
            error: true,
            hint:
                cause && typeof cause === 'object' && 'hint' in cause
                    ? String(cause.hint)
                    : undefined,
        }
    }

    // Show local credentials immediately. A slow reply must not put a removed
    // credential back, or replace a list the user has since switched to.
    async function reload(section: Section, changed = false) {
        if (!project.execute || !dir || closed) return
        query?.abort()
        const request = new AbortController()
        query = request
        const { command, read } = sections[section]
        note = undefined
        try {
            const local: Credential[] = read()
            const apple = section === 'certificates' || section === 'profiles'
            const noTeamKey = apple && local.length > 0 && !savedApiKeys().length
            if (noTeamKey) {
                for (const item of local) {
                    item.status =
                        section === 'certificates' &&
                        item.expires &&
                        Date.parse(item.expires) < Date.now()
                            ? 'expired'
                            : 'no_key'
                    if (section === 'profiles') item.certificateStatus = 'no_key'
                }
            }
            rows = entries(section, local, dir)
            if (!changed && (!local.length || noTeamKey)) return
            const all = section === 'keystores' || section === 'profiles'
            const { data, warnings } = await project.execute<Record<Section, Credential[]>>(
                [...command, '--action', 'list', ...(all ? ['--all'] : [])],
                request.signal,
            )
            if (request.signal.aborted) return
            rows = entries(section, data[section], dir)
            note = apple ? (staleNote(warnings) ?? undefined) : warnings[0]?.text
            if (note && !message?.error && !message?.exported && !message?.place)
                message = undefined
        } catch (error) {
            if (!request.signal.aborted) message = failure(error)
        } finally {
            if (!request.signal.aborted) {
                query = undefined
                redraw()
            }
        }
    }

    function leave() {
        if (!current) return
        current = undefined
        query?.abort()
        query = undefined
        rows = []
        message = note = undefined
    }

    function read(section: Section) {
        if (section !== current && !closed) {
            leave()
            current = section
            void reload(section)
        }
        return { rows, busy, message, note, disabled: !!operation || !project.execute || closed }
    }

    async function run(section: Section, action: Action, entry: Entry, answers: Answers) {
        if (!project.execute || operation || closed || section !== current) return
        const { command, name } = sections[section]
        const { item, owner } = entry
        let args = [...command, '--action', action]
        let env: Record<string, string> | undefined
        if (action === 'export' || action === 'remove') {
            if (!item || (action === 'remove' && answers.remove !== 'delete')) return
            args.push('--id', item.id)
            if (action === 'export') args.push('--dir', answers.dir)
        } else if (action === 'import') {
            const spec = importCredential(command, answers, owner?.id)
            args = spec.args
            env = { ...spec.env }
        } else if (section === 'certificates') {
            if (answers.kind === 'developer-id') {
                message = { text: 'Saved Developer ID Application certificate' }
                return reload(section, true)
            }
            args.push('--kind', answers.kind, '--issuer-id', answers['issuer-id'])
        } else if (owner?.id) {
            if (section === 'profiles')
                args.push(
                    '--distribution',
                    answers.distribution,
                    '--certificate',
                    answers.certificate,
                )
            args.push('--project', owner.id)
        } else return

        const request = new AbortController()
        operation = request
        let changed = false
        message = undefined
        busy =
            { create: 'Creating', import: 'Importing', export: 'Exporting', remove: 'Removing' }[
                action
            ] +
            ' ' +
            name +
            symbols.pending
        try {
            const { data, warnings } = await project.execute<Exported>(args, request.signal, env)
            changed = action !== 'export'
            if (current !== section || closed) return
            if (action === 'export') message = { text: 'Exported', exported: data }
            else if (warnings.length) message = { text: warnings[0].text, hint: warnings[0].hint }
            else
                message = {
                    text:
                        { create: 'Created', import: 'Imported', remove: 'Removed' }[action] +
                        ' ' +
                        name,
                }
        } catch (error) {
            if (current !== section || closed) return
            const cause = error instanceof Error ? error.cause : undefined
            if (
                section === 'apiKeys' &&
                action === 'import' &&
                cause &&
                typeof cause === 'object' &&
                'code' in cause &&
                cause.code === 'key_rejected'
            ) {
                ask(section, action, entry, answers)
            } else message = failure(error)
        } finally {
            busy = ''
            operation = undefined
            if (!closed && current === section && changed) void reload(section, true)
            if (!closed) redraw()
        }
    }

    function ask(section: Section, action: Action, entry: Entry, retry?: Answers) {
        const { owner, item } = entry
        const confirmId = (args: string[], env?: Record<string, string>) =>
            project.execute!(args, questions.signal, env)
        const title = action[0].toUpperCase() + action.slice(1) + ' ' + sections[section].name
        const note = owner?.name ?? item?.email ?? item?.keyId ?? item?.name ?? ''
        const prompt = (args: Form['args']) =>
            questions.open({
                id: 'credentials-' + section + '-' + action + (retry ? '-retry' : ''),
                title,
                note,
                args,
                submit: (values) => void run(section, action, entry, values),
            })
        if (action === 'remove' && item) {
            switch (section) {
                case 'keystores':
                    return prompt(removeArgs(owner))
                case 'profiles':
                    return prompt(removeProfileArgs(item, owner))
                case 'certificates':
                    return prompt(removeCertificateArgs(item))
                case 'apiKeys':
                    return prompt(removeApiKeyArgs(item))
                case 'serviceAccountKeys':
                    return prompt(removeServiceKeyArgs(item))
            }
        }
        if (action === 'export') return prompt(exportArgs())
        if (action === 'import') {
            switch (section) {
                case 'keystores':
                    return prompt(IMPORT_ARGS)
                case 'profiles':
                    return prompt(importProfileArgs(owner?.path, confirmId))
                case 'certificates':
                    return prompt(CERTIFICATE_ARGS)
                case 'apiKeys':
                    return prompt(retry ? retryApiKeyArgs(retry) : API_KEY_ARGS)
                case 'serviceAccountKeys':
                    return prompt(SERVICE_ACCOUNT_KEY_ARGS)
            }
        }
        if (section === 'keystores') return void run(section, action, entry, {})
        if (section === 'certificates') {
            return prompt(createCertificateArgs(apiKeyOptions(), confirmId))
        } else if (section === 'profiles') {
            const options = creatableDistributions(owner)
            if (options.length) return prompt(createProfileArgs(options, owner?.path, confirmId))
            message = {
                text: 'To create a profile you need a certificate. Create or import one in',
                place: PLACES.appleCertificates,
            }
        }
    }

    return {
        read,
        leave,
        questions,
        start(action: Action, entry: Entry = {}) {
            if (!current || operation || !project.execute || closed || questions.active) return
            message = undefined
            try {
                ask(current, action, entry)
            } catch (error) {
                message = failure(error)
            }
        },
        openPlace() {
            const place = message?.place
            if (place) nav.openAccount(place.platform as Platform, place.section)
        },
        close() {
            closed = true
            questions.close()
            operation?.abort()
            leave()
        },
    }
}
