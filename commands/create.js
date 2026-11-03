// Creates a new project. For now it asks for the options and prints them as JSON.
//
// Usage: uno create [--title <title>] [--app-id <id>] [--engine <engine>] [--ui <yes|no>] [--components <framework>] [--auto]
//
// --auto prints the options as JSON to stdout for other commands to consume.
import { resolveArgs } from '../lib/args.js'
import { slug } from '../lib/text.js'

export const ARGS = {
    title: {
        description: 'The title of the project',
        placeholder: 'My Game',
        default: 'My Game',
        required: true,
    },
    appId: {
        description: 'Unique app identifier',
        placeholder: (args) => `com.example.${slug(args.title).replaceAll('-', '')}`,
        default: (args) => `com.example.${slug(args.title).replaceAll('-', '')}`,
        validate: /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/,
    },
    engine: {
        description: 'Pick your favorite engine',
        options: ['three', 'pixi', 'pixi3d', 'babylon', 'babylon-lite', 'playcanvas', 'none'],
        default: 'three',
    },
    ui: {
        description: 'Add @uno.build/ui',
        options: ['yes', 'no'],
        default: 'yes',
    },
    components: {
        description: 'Component framework for the UI',
        options: ['react', 'vue', 'solid', 'none'],
        default: 'react',
        when: (args) => args.ui === 'yes',
    },
}

async function main() {
    const { args, auto } = await resolveArgs(ARGS)
    if (auto) {
        console.log(JSON.stringify(args, null, 4))
        return
    }
    console.log(`\n✔ ${args.title} created successfully\n\n  cd ${slug(args.title)}\n  uno dev\n`)
}

main()
