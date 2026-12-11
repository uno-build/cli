// The template folders of uno create, which commands/create.js copies one over the other into the
// new project, replacing the files they have in common:
//   templates/base: what every project has, the platforms and the font of the UI.
//   templates/demos/<demo>: the game that the engine shows, its assets and src/shared.ts, what
//     src/main.ts, the engine and src/ui share. Engines that show the same game share it, and with it
//     their UIs: three and babylon show the models, the fox and Michelle, and vanilla the cube.
//   templates/demos/<demo>/ui/<ui>: src/ui/index.ts (or src/ui/index.tsx), the UI of that game in that
//     framework, with init() and draw(), which src/main.ts calls the same whatever the framework, and
//     the other files of the UI beside it in src/ui.
//   templates/engines/<engine>: src/main.ts, the game in that engine, and its template.json:
//     demo: the demo it shows.
//     packages: the packages it installs.
//     transforms: bundler transforms it needs, written to uno.config.json.
//     sameVersionAs: { "<package>": "<package>" }, the packages that @uno.build/ui does not use,
//       so they are not among its peerDependencies, and that go at the version of one that is.
// The template.json and the ui folder of a demo are not copied.
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const TEMPLATES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates')
const BASE_DIR = join(TEMPLATES_DIR, 'base')
const DEMOS_DIR = join(TEMPLATES_DIR, 'demos')
const ENGINES_DIR = join(TEMPLATES_DIR, 'engines')
const TEMPLATE_FILE = 'template.json'

// <folder>/template.json, or {} when the folder has none.
export function readTemplate(folder) {
    const path = join(folder, TEMPLATE_FILE)
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
}

// The folders to copy for an engine and a ui, in order, or the reason there are none: an engine
// without a template, or a demo without that ui yet, with the argument to blame.
export function templateDirs({ engine, ui }) {
    const engineDir = join(ENGINES_DIR, engine)
    if (!existsSync(engineDir))
        return { error: `The ${engine} engine has no template yet.`, arg: 'engine' }
    const { demo } = readTemplate(engineDir)
    if (!demo) return { error: `${engine}/${TEMPLATE_FILE} says no demo.`, arg: 'engine' }
    const demoDir = join(DEMOS_DIR, demo)
    const uiDir = join(demoDir, 'ui', ui)
    if (!existsSync(uiDir))
        return { error: `The ${demo} demo of ${engine} has no ${ui} UI yet.`, arg: 'ui' }
    return { dirs: [BASE_DIR, demoDir, uiDir, engineDir] }
}

// Whether a file of a template folder goes to the project: all but its template.json and its ui
// folder, which only a demo has.
export function copiesFile(folder, source) {
    return dirname(source) !== folder || !['ui', TEMPLATE_FILE].includes(basename(source))
}
