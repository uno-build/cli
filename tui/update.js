// Only the interactive TUI checks npm. The package is that of uno, even when the current
// folder is a project with a package.json of its own.
import { execFile } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import semver from 'semver'

const ROOT = join(import.meta.dirname, '..')
const manifest = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const { name, version: current } = manifest(ROOT)
const isUpdate = (version) =>
    typeof version === 'string' && semver.valid(version) === version && semver.gt(version, current)

export async function checkForUpdate(signal) {
    try {
        const url = `https://registry.npmjs.org/${name.replace('/', '%2f')}/latest`
        const timeout = AbortSignal.timeout(3000)
        const response = await fetch(url, {
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        if (!response.ok) return null
        const { version: latest } = await response.json()
        if (isUpdate(latest)) return { current, latest }
    } catch {
        // Offline, timed out, or the registry did not return a package. Stay quiet.
    }
    return null
}

const run = promisify(execFile)

// Run outside the project, with npm's output kept out of Ink. On Windows npm is a .cmd file.
// The only variable argument is the package from our own manifest at a validated version.
async function runNpm(args) {
    const options = { cwd: homedir(), timeout: 120_000, windowsHide: true }
    const { stdout } =
        process.platform === 'win32'
            ? await run('cmd.exe', ['/d', '/c', 'npm', ...args], options)
            : await run('npm', args, options)
    return stdout.trim()
}

// Returns the version to restart into, or null for a checkout, npm link, local install or
// another npm prefix. Resolve the global root, but never follow a link at the package itself.
export async function installUpdate(latest, { dir = ROOT, npm = runNpm } = {}) {
    if (!isUpdate(latest)) throw new Error('Invalid update version')
    const globalRoot = await npm(['root', '-g'])
    if (join(realpathSync(globalRoot), name) !== realpathSync(dir)) return null

    // Another session may already have updated the CLI since we checked.
    const installed = manifest(dir).version
    if (semver.gte(installed, latest)) return installed
    await npm(['install', '-g', `${name}@${latest}`])
    if (manifest(dir).version !== latest)
        throw new Error('npm did not install the requested version')
    return latest
}
