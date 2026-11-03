// Creates a new project: copies templates/basic, fills in the files that depend on the options
// and installs the dependencies.
//
// Usage: uno create [--title <title>] [--app-id <id>] [--engine <engine>] [--ui <yes|no>] [--components <framework>] [--auto]
//
// --auto prints the options and the project directory as JSON to stdout for other commands to consume.
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fail, resolveArgs } from '../lib/args.js'
import { spinner } from '../lib/spinner.js'
import { slug } from '../lib/text.js'
import { ansi, colorize } from './bundle/shared.mjs'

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

const TEMPLATE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'basic')
// Template files with {{name}}, {{title}} and {{appId}} placeholders.
const TEMPLATED_FILES = ['platforms/ios/Info.plist']

// Installed with npm install, which saves each one pinned to its current version (^x.y.z).
function dependencies(args) {
    return ['@uno.build/runtime', ...(args.ui === 'yes' ? ['@uno.build/ui'] : [])]
}

function escapeXml(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function generatedFiles(args) {
    const pkg = { private: true }
    const config = {
        entry: 'src/main.ts',
        assets: 'assets/',
        dist: 'dist/',
        ...(args.ui === 'yes' && args.components !== 'none' ? { components: args.components } : {}),
        orientation: 'any',
        bundles: {
            native: { output: 'bundle/native.js', format: 'esm', minify: true, hermes: true },
            web: { output: 'bundle/web.js', format: 'esm', minify: true },
        },
    }
    return {
        'package.json': JSON.stringify(pkg, null, 4) + '\n',
        'uno.config.json': JSON.stringify(config, null, 4) + '\n',
    }
}

// Runs npm install with its output captured, so it does not clash with the spinner.
// Rejects with that output when npm fails.
function npmInstall(dir, packages) {
    return new Promise((resolvePromise, reject) => {
        const child = spawn('npm', ['install', ...packages], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
        let output = ''
        child.stdout.on('data', (data) => (output += data))
        child.stderr.on('data', (data) => (output += data))
        child.on('error', reject)
        child.on('close', (code) => (code === 0 ? resolvePromise() : reject(new Error(output.trim()))))
    })
}

function copyTemplate(dir, name, args) {
    cpSync(TEMPLATE_DIR, dir, { recursive: true })
    // npm drops .gitignore when packing the CLI, so the template ships it as "gitignore".
    renameSync(join(dir, 'gitignore'), join(dir, '.gitignore'))
    for (const file of TEMPLATED_FILES) {
        const path = join(dir, file)
        const content = readFileSync(path, 'utf8')
            .replaceAll('{{name}}', name)
            .replaceAll('{{title}}', escapeXml(args.title))
            .replaceAll('{{appId}}', args.appId)
        writeFileSync(path, content)
    }
    for (const [file, content] of Object.entries(generatedFiles(args))) {
        writeFileSync(join(dir, file), content)
    }
}

async function main() {
    const { args, auto } = await resolveArgs(ARGS, {
        description: 'Creates a new project. With --auto, prints the options and the project directory as JSON.',
    })

    // The directory and the iOS executable are named after the title.
    const name = slug(args.title)
    if (!name) fail(`The title needs at least one letter or digit: ${args.title}`)
    const dir = resolve(name)
    if (existsSync(dir) && readdirSync(dir).length > 0) fail(`Directory ${dir} already exists and is not empty.`)

    await spinner('Copying template', async () => copyTemplate(dir, name, args), { silent: auto })

    const packages = dependencies(args)
    try {
        await spinner('Installing dependencies', () => npmInstall(dir, packages), { silent: auto })
    } catch (error) {
        console.error(`\n${error.message}\n\n${colorize('✖', ansi.red)} npm install failed. Run "npm install ${packages.join(' ')}" in ${dir} when the problem is fixed.\n`)
    }

    if (auto) {
        console.log(JSON.stringify({ ...args, dir }, null, 4))
        return
    }
    console.log(`\n${colorize('✔', ansi.green)} ${args.title} created successfully\n\n  cd ${name}\n  uno dev\n`)
}

main()
