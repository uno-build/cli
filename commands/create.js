// Creates a new project: copies templates/basic, fills in the files that depend on the options
// and installs the dependencies. "uno create --help" lists the options, generated from ARGS.
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineArgs, fail, parseFlags, resolveQuestions, run } from '../lib/args.js'
import { spinner } from '../lib/spinner.js'
import { slug } from '../lib/text.js'
import { colorize, colors, command, indented, section, success } from '../lib/style.js'

// The project goes in a new directory or an empty one, such as "." for the current directory.
function checkDir(dir) {
    const path = resolve(dir)
    if (!existsSync(path)) return true
    if (!statSync(path).isDirectory()) return `${dir} already exists and is not a directory`
    return readdirSync(path).length === 0 ? true : `${dir} already exists and is not empty`
}

export const ARGS = defineArgs({
    name: {
        badge: 'name',
        description: 'The name of the project',
        placeholder: 'My Game',
        default: 'My Game',
        required: true,
    },
    dir: {
        badge: 'dir',
        description: 'Where should we create your project?',
        default: (args) => `./${slug(args.name)}`,
        validate: checkDir,
    },
    appId: {
        badge: 'app id',
        description: 'Unique app identifier',
        placeholder: (args) => `com.example.${slug(args.name).replaceAll('-', '')}`,
        default: (args) => `com.example.${slug(args.name).replaceAll('-', '')}`,
        validate: /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/,
    },
    engine: {
        badge: 'engine',
        description: 'Pick your favorite engine',
        options: [
            { value: 'three', label: 'Three.js', hint: '(recommended)' },
            { value: 'pixi', label: 'PixiJS' },
            { value: 'pixi3d', label: 'Pixi3D' },
            { value: 'babylon', label: 'Babylon.js' },
            'babylon-lite',
            { value: 'playcanvas', label: 'PlayCanvas' },
            { value: 'none', hint: '(no engine)' },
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

// The ui options that are a component framework, written to uno.config.json as components.
const UI_FRAMEWORKS = ['react', 'vue', 'solid']

const TEMPLATE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'basic')
// Template files with {{name}}, {{executable}} and {{appId}} placeholders.
const TEMPLATED_FILES = ['platforms/ios/Info.plist']

// Installed with npm install, which saves each one pinned to its current version (^x.y.z).
function dependencies(args) {
    return ['@uno.build/runtime', ...(args.ui !== 'none' ? ['@uno.build/ui'] : [])]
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
        ...(UI_FRAMEWORKS.includes(args.ui) ? { components: args.ui } : {}),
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

function copyTemplate(dir, executable, args) {
    cpSync(TEMPLATE_DIR, dir, { recursive: true })
    // npm drops .gitignore when packing the CLI, so the template ships it as "gitignore".
    renameSync(join(dir, 'gitignore'), join(dir, '.gitignore'))
    for (const file of TEMPLATED_FILES) {
        const path = join(dir, file)
        const content = readFileSync(path, 'utf8')
            .replaceAll('{{name}}', escapeXml(args.name))
            .replaceAll('{{executable}}', executable)
            .replaceAll('{{appId}}', args.appId)
        writeFileSync(path, content)
    }
    for (const [file, content] of Object.entries(generatedFiles(args))) {
        writeFileSync(join(dir, file), content)
    }
}

async function main() {
    const flags = parseFlags(ARGS, {
        description: 'Creates a new project. With --auto, prints the options and the project directory as JSON.',
    })
    // With --auto, stdout carries only the JSON.
    const { auto } = flags
    if (!auto) {
        console.log('')
        console.log(`${section("    Let's create a game!    ", { background: 'lilac' })}\n`)
        console.log('')
    }
    const args = await resolveQuestions(ARGS, flags)

    // The iOS executable is named after the game, whatever the directory is called.
    const executable = slug(args.name)
    if (!executable) fail(`The name needs at least one letter or digit: ${args.name}`)
    const dir = resolve(args.dir)

    if (!auto) console.log(`${section('Creating the project')}\n`)
    await spinner('Copying template', async () => copyTemplate(dir, executable, args), { silent: auto })

    const packages = dependencies(args)
    try {
        await spinner('Installing dependencies', () => npmInstall(dir, packages), { silent: auto })
    } catch (installError) {
        // npm's own output says what went wrong; the project is not usable without its dependencies.
        console.error(`\n${indented(colorize(installError.message, colors.red))}\n`)
        fail(`npm install failed. Run "npm install ${packages.join(' ')}" in ${dir} when the problem is fixed.`)
    }

    if (auto) {
        console.log(JSON.stringify({ ...args, dir }, null, 4))
        return
    }
    console.log(success(`${args.name} created successfully`))

    console.log(`${section('Next steps')}\n`)
    // In the current directory there is nothing to cd into.
    const path = relative(process.cwd(), dir)
    const cd = /[\s'"]/.test(path) ? `'${path.replaceAll("'", `'\\''`)}'` : path
    if (cd) console.log(command(`cd ${cd}`))
    console.log(command('uno dev'))
    console.log('')
}

run(main)
