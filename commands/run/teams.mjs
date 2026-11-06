// The teams of the Apple accounts added to Xcode, in Xcode → Settings → Accounts, which Xcode
// signs with when uno run or uno build builds for a device: it creates the certificate and the profile, and
// registers the device, with the account of the team. A free account has a team of its own too,
// a Personal Team. Used by uno run and uno build to ask which one signs.
import { spawnSync } from 'node:child_process'

// Each one as { id, name, free, type }, once even when two accounts share it. Xcode keeps them in
// its defaults, by account: the defaults have dates and data, which JSON cannot hold, so only
// the key of the teams is read.
export function xcodeTeams() {
    const defaults = spawnSync('defaults', ['export', 'com.apple.dt.Xcode', '-'], {
        encoding: 'utf8',
    })
    if (defaults.status !== 0) return []
    const teams = spawnSync(
        'plutil',
        ['-extract', 'IDEProvisioningTeamByIdentifier', 'json', '-o', '-', '-'],
        { input: defaults.stdout, encoding: 'utf8' },
    )
    if (teams.status !== 0) return []

    const found = new Map()
    for (const team of Object.values(JSON.parse(teams.stdout)).flat()) {
        if (found.has(team.teamID)) continue
        found.set(team.teamID, {
            id: team.teamID,
            name: team.teamName,
            free: team.isFreeProvisioningTeam === true,
            type: team.teamType,
        })
    }
    return [...found.values()]
}
