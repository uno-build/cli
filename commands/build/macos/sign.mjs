import { existsSync } from 'node:fs'
import { identityKind, keychainIdentities, withP12Identity } from '../../../lib/apple.js'
import { certificateFor, savedApiKeys, savedCertificates, savedCredential } from '../../../lib/credentials.js'
import { fail } from '../../../lib/output.js'

// Keep passwords and paths out of command options, build manifests and TUI state.
function managedIdentities(certificates) {
    return certificates
        .filter((item) => new Date(item.expires) > new Date() && !['revoked', 'expired'].includes(item.status))
        .map(({ id, sha1, name, team, kind }) => ({ id, hash: sha1, name, team, kind }))
}

export function developerIds() {
    const ids = new Map()
    for (const { hash, name } of [...keychainIdentities(), ...managedIdentities(savedCertificates('macos'))]) {
        if (identityKind(name) === 'developer-id')
            ids.set(hash, { value: hash, label: name, hint: hash.slice(0, 8) })
    }
    if (!ids.size)
        fail('Direct downloads require Developer ID Application. Create it in Xcode or the Apple Developer portal, or import its .p12 in Build Credentials → Apple. For App Store Connect, choose Mac App Store.', {
            code: 'signing_failed',
        })
    return [...ids.values()]
}

// Apple names installer identities either after the holder and team, or just the team ID.
function teamId(name) {
    const match = name.match(/(?:\(([A-Z0-9]+)\)|: ([A-Z0-9]+))$/)
    return match?.[1] ?? match?.[2]
}

function keychainStoreIdentities() {
    const apps = keychainIdentities().filter(({ name }) => {
        const kind = identityKind(name)
        return (kind === 'distribution' || kind === 'mac-application') && certificateFor({ kind, name }, 'macos')
    })
    const installers = keychainIdentities([]).filter(({ name }) => identityKind(name) === 'mac-installer')
    return [...apps, ...installers]
}

// Both signatures must come from the selected source and team.
export function storePairs(certificates) {
    const identities = certificates ? managedIdentities(certificates) : keychainStoreIdentities()
    const pairs = new Map()
    for (const identity of identities) {
        const team = identity.team ?? teamId(identity.name)
        if (!team || identity.kind === 'developer-id') continue
        if (!pairs.has(team)) pairs.set(team, {})
        const role = identityKind(identity.name) === 'mac-installer' ? 'installer' : 'application'
        pairs.get(team)[role] ??= identity
    }
    return pairs
}

export function storeTeams({ signing, certificates, prepare = false }) {
    const managed = signing === 'managed'
    const pairs = storePairs(managed ? certificates ?? savedCertificates('macos') : undefined)
    const keys = managed ? savedApiKeys() : []
    const teams = []
    for (const [team, { application, installer }] of pairs) {
        if (!application || !installer) continue
        teams.push({
            value: team,
            label: team,
            hint: application.name,
            aliases: keys.filter((key) => key.team === team).map((key) => key.issuerId),
            application,
            installer,
        })
    }
    if (prepare) {
        for (const { team, issuerId, keyId } of keys) {
            const pair = pairs.get(team)
            if (pair?.application && pair.installer) continue
            const missing = pair?.application
                ? 'Mac Installer Distribution'
                : pair?.installer ? 'Apple Distribution' : 'Apple Distribution and Mac Installer Distribution'
            teams.push({ value: issuerId, label: team ?? keyId, hint: `(create ${missing})`, create: true })
        }
        return teams
    }
    if (!teams.length)
        fail(`No team has both Apple Distribution and Mac Installer Distribution in ${managed ? 'Uno' : 'Keychain'}.`, {
            code: 'missing_credentials',
            hint: managed
                ? 'Run uno credentials macos certificate ensure or import both .p12 files.'
                : 'Install Apple Distribution and Mac Installer Distribution with their private keys in Keychain.',
        })
    return teams
}

// Preserve builds without --signing, preferring a complete Uno pair for the requested team.
export function defaultStoreSigning(team) {
    const teams = storeTeams({ signing: 'managed', prepare: true })
    return teams.some((item) => !item.create && (!team || item.value === team || item.aliases.includes(team)))
        ? 'managed' : 'keychain'
}

// A managed identity is unlocked only for the operation that uses its private key.
export function withMacIdentity(id, task) {
    if (!id) return task()
    const saved = savedCredential('certificate', id)
    if (!saved || !existsSync(saved.file))
        fail('The macOS signing certificate is missing. Import its .p12 again.', { code: 'missing_credentials' })
    return withP12Identity(saved.file, saved.password, ({ keychain }) => task(keychain), saved)
}
