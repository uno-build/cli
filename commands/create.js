// Creates a new project: copies templates/basic, fills in the files that depend on the options
// and installs the dependencies. "uno create --help" lists the options, generated from ARGS.
import { chmodSync, cpSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CommandError, fail, parseFlags, resolveQuestions, run } from '../lib/args.js'
import { spinner } from '../lib/spinner.js'
import { slug } from '../lib/text.js'
import { colorize, colors, command, indented, section, success } from '../lib/style.js'
import { writeXcodeEnv } from './build/ios/xcode.mjs'
import { ARGS } from './create/args.mjs'

// The questions live in create/args.mjs, which the TUI asks too.
export { ARGS }

// The ui options that are a component framework, written to uno.config.json as components.
const UI_FRAMEWORKS = ['react', 'vue', 'solid']

// The packages each engine and ui option adds to the project; an option missing here adds
// nothing. Their versions are not kept here: @uno.build/ui declares the ones uno is built for as
// its peerDependencies, and they are taken from there.
const ENGINE_PACKAGES = {
    three: ['three', '@types/three'],
}
const UI_PACKAGES = {
    react: ['react', 'react-reconciler', '@types/react'],
}

const TEMPLATE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'basic')
// Template files with {{name}}, {{executable}} and {{app-id}} placeholders, and how each escapes the name.
const TEMPLATED_FILES = {
    'platforms/ios/Info.plist': escapeXml,
    'platforms/ios/App.xcodeproj/project.pbxproj': escapeXml,
    'platforms/ios/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme': escapeXml,
    'platforms/android/settings.gradle': escapeXml,
    'platforms/android/app/build.gradle': escapeXml,
    'platforms/android/app/src/main/res/values/strings.xml': escapeAndroidString,
}

// The uno packages, installed by name with npm install, which saves each one pinned to its
// current version (^x.y.z). @uno.build/ui only goes with a UI.
function unoPackages(args) {
    return ['@uno.build/runtime', ...(args.ui !== 'none' ? ['@uno.build/ui'] : [])]
}

// The packages of the chosen engine and ui, at the versions declared by the @uno.build/ui that
// npm install picks (its latest). Asked even with --ui none, since they are the versions uno
// supports. A package it has no version for is an error rather than an unchecked latest.
async function choiceDependencies(dir, args) {
    const names = [...(ENGINE_PACKAGES[args.engine] ?? []), ...(UI_PACKAGES[args.ui] ?? [])]
    if (names.length === 0) return {}
    const peers = JSON.parse(
        await npm(dir, ['view', '@uno.build/ui', 'peerDependencies', '--json']),
    )
    const missing = names.filter((name) => !(name in peers))
    if (missing.length > 0)
        fail(
            `@uno.build/ui has no version for ${missing.join(', ')}. Add it to its peerDependencies.`,
        )
    return Object.fromEntries(names.map((name) => [name, peers[name]]))
}

// Writes the engine and ui packages to package.json with their versions, types (@types/…) as
// devDependencies, then npm install adds the uno packages next to them and installs everything.
async function installDependencies(dir, args) {
    const versions = Object.entries(await choiceDependencies(dir, args))
    const dependencies = Object.fromEntries(
        versions.filter(([name]) => !name.startsWith('@types/')),
    )
    const devDependencies = Object.fromEntries(
        versions.filter(([name]) => name.startsWith('@types/')),
    )
    if (versions.length > 0) {
        const path = join(dir, 'package.json')
        const pkg = JSON.parse(readFileSync(path, 'utf8'))
        if (Object.keys(dependencies).length > 0) pkg.dependencies = dependencies
        if (Object.keys(devDependencies).length > 0) pkg.devDependencies = devDependencies
        writeFileSync(path, JSON.stringify(pkg, null, 4) + '\n')
    }
    await npm(dir, ['install', ...unoPackages(args)])
}

function escapeXml(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// A string resource of Android is XML whose backslashes and quotes escape, and which a leading @ or ? would make a
// reference.
function escapeAndroidString(text) {
    return escapeXml(text)
        .replace(/[\\'"]/g, '\\$&')
        .replace(/^[@?]/, '\\$&')
}

function generatedFiles(args) {
    const pkg = {}
    // version is the version of the app, CFBundleShortVersionString on iOS: build/ios/xcode.mjs writes it.
    const config = {
        version: '1.0.0',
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

// Runs npm with its output captured, so it does not clash with the spinner. Resolves with what it
// printed to stdout, and rejects with all its output when it fails.
function npm(dir, args) {
    return new Promise((resolvePromise, reject) => {
        const child = spawn('npm', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let output = ''
        child.stdout.on('data', (data) => {
            stdout += data
            output += data
        })
        child.stderr.on('data', (data) => (output += data))
        child.on('error', reject)
        child.on('close', (code) =>
            code === 0 ? resolvePromise(stdout) : reject(new Error(output.trim())),
        )
    })
}

function copyTemplate(dir, executable, args) {
    cpSync(TEMPLATE_DIR, dir, { recursive: true })
    // npm drops .gitignore when packing the CLI, so the template ships it as "gitignore".
    renameSync(join(dir, 'gitignore'), join(dir, '.gitignore'))
    for (const [file, escapeName] of Object.entries(TEMPLATED_FILES)) {
        const path = join(dir, file)
        const content = readFileSync(path, 'utf8')
            .replaceAll('{{name}}', escapeName(args.name))
            .replaceAll('{{executable}}', executable)
            .replaceAll('{{app-id}}', args['app-id'])
        writeFileSync(path, content)
    }
    for (const [file, content] of Object.entries(generatedFiles(args))) {
        writeFileSync(join(dir, file), content)
    }
    // npm may drop the mode of the files when packing the CLI, and the Gradle wrapper runs as a command.
    chmodSync(join(dir, 'platforms/android/gradlew'), 0o755)
    // So that App.xcodeproj builds in Xcode from the start, before any uno command.
    writeXcodeEnv(dir)
}

async function main() {
    const flags = parseFlags(ARGS, {
        description:
            'Creates a new project. With --auto, prints the options and the project directory as JSON.',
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
    await spinner('Copying template', async () => copyTemplate(dir, executable, args), {
        silent: auto,
    })

    const packages = unoPackages(args)
    try {
        await spinner('Installing dependencies', () => installDependencies(dir, args), {
            silent: auto,
        })
    } catch (installError) {
        // A missing version is our own error, already worded; anything else comes from npm.
        if (installError instanceof CommandError) throw installError
        // npm's own output says what went wrong; the project is not usable without its dependencies.
        console.error(`\n${indented(colorize(installError.message, colors.red))}\n`)
        fail(
            `npm install failed. Run "npm install ${packages.join(' ')}" in ${dir} when the problem is fixed.`,
        )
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
    console.log(command('uno run'))
    console.log('')
}

run(main)
