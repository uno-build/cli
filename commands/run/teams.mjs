// The teams of the Apple accounts added to Xcode, in Xcode → Settings → Accounts, which Xcode
// signs with when uno run or uno build builds for a device: it creates the certificate and the profile, and
// registers the device, with the account of the team. A free account has a team of its own too,
// a Personal Team. Used by uno run and uno build to ask which one signs.
import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'

// Apple Development certificates carry the team ID in OU and the team name in O.
// Use the public certificate for display only, never to infer signing permissions.
function developmentTeamName(id, run) {
    const result = run('security', ['find-certificate', '-a', '-c', 'Apple Development:', '-p'], {
        encoding: 'utf8',
    })
    if (result.status !== 0) return
    const certificates = result.stdout.match(/-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----/gs)
    for (const pem of certificates ?? []) {
        try {
            const { OU, O } = new X509Certificate(pem).toLegacyObject().subject
            if (OU === id && typeof O === 'string' && O.trim()) return O.trim()
        } catch {
            // An unreadable certificate must not hide the remembered team.
        }
    }
}

// Extract individual keys because other Xcode preferences contain dates and binary data.
// Deduplicate teams shared by several accounts.
export function xcodeTeams(run = spawnSync) {
    const defaults = run('defaults', ['export', 'com.apple.dt.Xcode', '-'], {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
    })
    if (defaults.status !== 0) return []
    const teams = run(
        'plutil',
        ['-extract', 'IDEProvisioningTeamByIdentifier', 'json', '-o', '-', '-'],
        { input: defaults.stdout, encoding: 'utf8' },
    )
    const accounts = teams.status === 0 ? JSON.parse(teams.stdout) : {}

    const found = new Map()
    for (const team of Object.values(accounts).flat()) {
        if (found.has(team.teamID)) continue
        found.set(team.teamID, {
            id: team.teamID,
            name: team.teamName,
            free: team.isFreeProvisioningTeam === true,
            type: team.teamType,
        })
    }
    if (found.size) return [...found.values()]

    // Xcode can keep its last selection even when its account cache is empty.
    // This ID alone proves neither an active session nor a paid membership.
    const last = run(
        'plutil',
        ['-extract', 'IDEProvisioningTeamManagerLastSelectedTeamID', 'raw', '-o', '-', '-'],
        { input: defaults.stdout, encoding: 'utf8' },
    )
    const id = last.stdout?.trim()
    if (last.status !== 0 || !/^[A-Z0-9]{10}$/.test(id)) return []
    return [{ id, name: developmentTeamName(id, run), lastSelected: true }]
}
