import { keychainIdentities } from '../../../lib/apple.js'
import { fail } from '../../../lib/output.js'

export function developerIds() {
    const ids = keychainIdentities().filter(({ name }) => name.startsWith('Developer ID Application:'))
    if (!ids.length)
        fail('Install a Developer ID Application certificate and its private key in Keychain to sign a direct download.', {
            code: 'signing_failed',
        })
    return ids.map(({ hash, name }) => ({ value: hash, label: name, hint: hash.slice(0, 8) }))
}

// Apple names installer identities either after the holder and team, or just the team ID.
function teamId(name) {
    const match = name.match(/(?:\(([A-Z0-9]+)\)|: ([A-Z0-9]+))$/)
    return match?.[1] ?? match?.[2]
}

// Each team needs an identity for codesign and one for productbuild.
export function storeTeams() {
    const apps = keychainIdentities().filter(({ name }) =>
        /^(Apple Distribution|3rd Party Mac Developer Application):/.test(name),
    )
    const installers = keychainIdentities([]).filter(({ name }) =>
        /^(3rd Party Mac Developer Installer|Mac Installer Distribution):/.test(name),
    )
    const teams = new Map()
    for (const { name, hash } of apps) {
        const id = teamId(name)
        if (!id || teams.has(id)) continue
        const installer = installers.find((item) => teamId(item.name) === id)
        if (installer) teams.set(id, { value: id, label: name, application: hash, installer: installer.name })
    }
    if (!teams.size)
        fail('Install Apple Distribution and Mac Installer Distribution certificates with their private keys for the same team in Keychain.', {
            code: 'signing_failed',
        })
    return [...teams.values()]
}
