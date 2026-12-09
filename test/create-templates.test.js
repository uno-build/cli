import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ARGS } from '../commands/create/args.mjs'
import { TEMPLATES_DIR, templateDirs } from '../commands/create/templates.mjs'

const values = (arg) => ARGS[arg].options.map((option) => option.value)
const engines = values('engine').filter((engine) =>
    existsSync(join(TEMPLATES_DIR, 'engines', engine)),
)
// The UIs that are still to be made: vue and solid everywhere, and react for the cube demo.
const isPending = (engine, ui) =>
    ['vue', 'solid'].includes(ui) || (engine === 'vanilla' && ui === 'react')
const uiFile = (ui) => (ui === 'react' || ui === 'solid' ? 'src/ui.tsx' : 'src/ui.ts')

// Every engine with a template has a UI for every ui option, so that no combination that uno
// create offers fails, and each one brings src/main.ts, src/ui.ts(x) and src/shared.ts.
describe('create templates', () => {
    for (const engine of engines) {
        for (const ui of values('ui')) {
            test(`${engine} with --ui ${ui}`, { todo: isPending(engine, ui) }, () => {
                const { dirs, error } = templateDirs({ engine, ui })
                assert.equal(error, undefined)
                for (const file of ['src/main.ts', uiFile(ui), 'src/shared.ts']) {
                    assert.ok(
                        dirs.some((dir) => existsSync(join(dir, file))),
                        `${file} is in none of ${dirs.join(', ')}`,
                    )
                }
            })
        }
    }

    test('an engine without a template is an error of --engine', () => {
        const { error, arg } = templateDirs({ engine: 'nope', ui: 'plain' })
        assert.match(error, /no template/)
        assert.equal(arg, 'engine')
    })
})
