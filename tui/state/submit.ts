import { listArgs, storeInfo, startUpload, UPLOADED_FOR } from '../lib/submit.js'
import type { StorePlatform } from './navigation.ts'
import type { Project } from './project.ts'

interface StoreListing {
    builds?: {
        id: string
        version?: string
        buildNumber: string
        url?: string
        appStore?: { state: string; version: string }
    }[]
    releases?: { track: string; versionCodes: string[]; status: string }[]
    versionCodes?: string[]
}

interface Store {
    appId?: string
    hasKey: boolean
    loading?: AbortController
    data?: StoreListing
    error?: { message: string; hint?: string }
    checked?: number
    lastUpload?: number
}

// Each project owns its two stores. A response for one app must never change
// the list or eligibility of another, even if the user switches tabs mid-query.
export function createStores(project: Project) {
    const { dir, submitter, execute } = project
    const stores = new Map<StorePlatform, Store>()
    let current: StorePlatform | undefined
    let closed = false

    async function load(platform: StorePlatform, store: Store) {
        if (!execute || !store.appId || !store.hasKey || closed) return
        store.loading?.abort()
        const request = new AbortController()
        store.loading = request
        store.error = undefined
        try {
            const { data } = await execute<StoreListing>(
                listArgs(platform, store.appId),
                request.signal,
            )
            if (!request.signal.aborted) store.data = data
        } catch (error) {
            if (request.signal.aborted) return
            const cause = error instanceof Error ? error.cause : undefined
            store.error = {
                message: error instanceof Error ? error.message : String(error),
                hint:
                    cause && typeof cause === 'object' && 'hint' in cause
                        ? String(cause.hint)
                        : undefined,
            }
        } finally {
            if (!request.signal.aborted) {
                store.loading = undefined
                store.checked = Date.now()
                project.redraw()
            }
        }
    }

    // Only read the native project and credential files on entry or after a
    // submission. The runner keeps the last command per platform across tabs.
    function read(platform: StorePlatform) {
        const job = submitter?.targets.get(platform)
        const finished = job && !job.command ? job.commands.at(-1)?.id : undefined
        let store = stores.get(platform)
        const changed = finished !== undefined && finished !== store?.lastUpload
        if (!store || ((current !== platform || changed) && !closed)) {
            current = platform
            const info = dir ? storeInfo(dir, platform) : { hasKey: false, appId: undefined }
            if (!store || store.appId !== info.appId || store.hasKey !== info.hasKey) {
                store?.loading?.abort()
                store = info
                stores.set(platform, store)
            }
            if (changed) store.lastUpload = finished
            const stale = !store.checked || Date.now() - store.checked >= UPLOADED_FOR
            if (changed || (stale && !store.loading)) void load(platform, store)
        }
        return store
    }

    function upload(build: { store: StorePlatform; key: string }) {
        if (!dir || !submitter || closed) return
        const store = stores.get(build.store)
        if (!store?.hasKey || store.loading) return
        startUpload(submitter, dir, build)
    }

    return {
        read,
        upload,
        retry(platform: StorePlatform) {
            const store = stores.get(platform)
            if (store && !store.loading) void load(platform, store)
        },
        leave() {
            current = undefined
        },
        close() {
            closed = true
            for (const store of stores.values()) store.loading?.abort()
        },
    }
}
