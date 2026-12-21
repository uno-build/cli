// Uno resolves its credential and recent-project paths at module load time.
// Load this before importing the application in the test process.
import { after } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const testHome = mkdtempSync(join(tmpdir(), 'uno-tui-home-'))
const original = { ...process.env }
process.env.HOME = process.env.USERPROFILE = testHome
for (const name of [
    'UNO_KEYSTORE',
    'UNO_KEYSTORE_PASSWORD',
    'UNO_KEY_PASSWORD',
    'UNO_CERTIFICATE_PASSWORD',
    'UNO_IDENTITY_P12',
    'UNO_IDENTITY_PASSWORD',
])
    delete process.env[name]
after(() => {
    process.env = original
    rmSync(testHome, { recursive: true, force: true })
})
