// The questions of uno create: the title, the folder, the app id, which is not asked, the engine and the UI.
// commands/create.js asks them on the command line, and the TUI in a dialog of its own, so both
// ask the same.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { APP_ID_PATTERN, provisionalAppId } from '../../lib/app-id.js'
import { defineArgs } from '../../lib/args.js'
import { slug } from '../../lib/text.js'

// The project goes in a new directory or an empty one, such as "." for the current directory.
function checkDir(dir) {
    const path = resolve(dir)
    if (!existsSync(path)) return true
    if (!statSync(path).isDirectory()) return `${dir} already exists and is not a directory`
    return readdirSync(path).length === 0 ? true : `${dir} already exists and is not empty`
}

export const ARGS = defineArgs({
    title: {
        badge: 'title',
        description: 'The title of the project',
        placeholder: 'My Game',
        default: 'My Game',
        required: true,
    },
    dir: {
        badge: 'dir',
        description: 'Where should we create your project?',
        default: (args) => `./${slug(args.title)}`,
        validate: checkDir,
    },
    // Not asked: the provisional uno.build.<title> by default, which runs everywhere but in the stores,
    // until "uno app-id --set" gives the real one, which the TUI asks once something needs it (see
    // lib/app-id.js). An agent that knows it passes it here.
    'app-id': {
        badge: 'app id',
        description: 'The app id, the bundle id of iOS and the application id of Android; by default a provisional one, set later with uno app-id',
        default: (args) => provisionalAppId(args.title),
        validate: APP_ID_PATTERN,
        ask: false,
    },
    engine: {
        badge: 'engine',
        description: 'Pick your favorite engine',
        options: [
            { value: 'three', label: 'Three.js', hint: '(recommended)' },
            { value: 'pixi', label: 'PixiJS' },
            // { value: 'pixi3d', label: 'Pixi3D' },
            { value: 'babylon', label: 'Babylon.js' },
            'babylon-lite',
            { value: 'playcanvas', label: 'PlayCanvas' },
            { value: 'vanilla', hint: '(no engine)' },
        ],
        default: 'three',
    },
    // A framework adds @uno.build/ui with its components, plain adds it without a framework, and
    // none leaves it out.
    ui: {
        badge: 'ui',
        description: 'UI framework for @uno.build/ui',
        options: [
            { value: 'react', label: 'React' },
            { value: 'vue', label: 'Vue' },
            { value: 'solid', label: 'Solid' },
            { value: 'plain', hint: '(@uno.build/ui without a framework)' },
            { value: 'none', hint: '(no UI)' },
        ],
        default: 'react',
    },
})
