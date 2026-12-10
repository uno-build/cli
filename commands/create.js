// Creates a new project: copies the template folders of its engine and ui over it (see
// create/templates.mjs), fills in the files that depend on the options and installs the dependencies. "uno create --help" lists the options, generated from ARGS.
import { chmodSync, cpSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { CommandError, fail, parseFlags, resolveArgs, run } from '../lib/args.js'
import { emitExec, step } from '../lib/output.js'
import { rememberProject } from '../lib/projects.js'
import { slug } from '../lib/text.js'
import { writeXcodeEnv } from './build/ios/xcode.mjs'
import { ARGS } from './create/args.mjs'
import { copiesFile, readTemplate, templateDirs } from './create/templates.mjs'

// The questions live in create/args.mjs, which the TUI asks too.
export { ARGS }

// The ui options that are a component framework, written to uno.config.json as components.
const UI_FRAMEWORKS = ['react', 'vue', 'solid']

// The packages each ui option adds to the project; an option missing here adds nothing. Those of
// each engine are in its template.json. Their versions are not kept here: @uno.build/ui declares
// the ones uno is built for in its peerDependencies (or devDependencies for build compilers), and
// they are taken from there.
const UI_PACKAGES = {
    react: ['react', 'react-reconciler', '@types/react'],
    solid: ['solid-js', '@solidjs/universal', '@dom-expressions/compiler'],
}

// Template files with {{title}}, {{executable}} and {{app-id}} placeholders, and how each escapes the title.
const TEMPLATED_FILES = {
    'platforms/ios/Info.plist': escapeXml,
    'platforms/ios/App.xcodeproj/project.pbxproj': escapeXml,
    'platforms/ios/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme': escapeXml,
    'platforms/android/settings.gradle': escapeXml,
    'platforms/android/app/build.gradle': escapeXml,
}

// The uno packages, installed by name with npm install, which saves each one pinned to its
// current version (^x.y.z).
const UNO_PACKAGES = ['@uno.build/runtime', '@uno.build/ui']

// The packages of the chosen engine and ui, at the versions declared by the @uno.build/ui that
// npm install picks (its latest). peerDependencies win over devDependencies; types (@types/…) and
// packages only in devDependencies (like build compilers) go into devDependencies. A package it
// has no version for is an error rather than an unchecked latest.
async function choiceDependencies(dir, dirs, args) {
    const templates = dirs.map(readTemplate)
    const names = [
        ...templates.flatMap((template) => template.packages ?? []),
        ...(UI_PACKAGES[args.ui] ?? []),
    ]
    if (names.length === 0) return { dependencies: {}, devDependencies: {} }
    const { peerDependencies: peers = {}, devDependencies: devs = {} } = JSON.parse(
        await npm(dir, ['view', '@uno.build/ui', 'peerDependencies', 'devDependencies', '--json']),
    )
    const sameVersionAs = Object.assign({}, ...templates.map((t) => t.sameVersionAs ?? {}))
    const key = (name) => sameVersionAs[name] ?? name
    const version = (name) => peers[key(name)] ?? devs[key(name)]
    const missing = names.filter((name) => !version(name))
    if (missing.length > 0)
        fail(
            `@uno.build/ui has no version for ${missing.join(', ')}. Add it to its peerDependencies.`,
        )
    const isDev = (name) => name.startsWith('@types/') || !peers[key(name)]
    return {
        dependencies: Object.fromEntries(
            names.filter((name) => !isDev(name)).map((name) => [name, version(name)]),
        ),
        devDependencies: Object.fromEntries(
            names.filter(isDev).map((name) => [name, version(name)]),
        ),
    }
}

// Writes the engine and ui packages to package.json with their versions, then npm install adds
// the uno packages next to them and installs everything.
async function installDependencies(dir, dirs, args) {
    const { dependencies, devDependencies } = await choiceDependencies(dir, dirs, args)
    if (Object.keys(dependencies).length > 0 || Object.keys(devDependencies).length > 0) {
        const path = join(dir, 'package.json')
        const pkg = JSON.parse(readFileSync(path, 'utf8'))
        if (Object.keys(dependencies).length > 0) pkg.dependencies = dependencies
        if (Object.keys(devDependencies).length > 0) pkg.devDependencies = devDependencies
        writeFileSync(path, JSON.stringify(pkg, null, 4) + '\n')
    }
    await npm(dir, ['install', ...UNO_PACKAGES])
}

function escapeXml(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function generatedFiles(args, id) {
    const pkg = {}
    // id names the project: its credentials in ~/.uno/credentials, and the cloud, are
    // kept by it, so that the title, the bundle id of iOS and the application id of Android can
    // differ and change. A random UUID, unique without asking anyone.
    // title is the name of the app under its icon, and version its version: the builds write both
    // into the app, CFBundleDisplayName and CFBundleShortVersionString on iOS (build/ios/xcode.mjs),
    // its label and versionName on Android (app/build.gradle). They are changed here, and so is
    // build, CFBundleVersion and versionCode, which the stores take once for each upload.
    const config = {
        id,
        title: args.title,
        version: '1.0.0',
        build: 1,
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

// Runs npm with its output captured, so that stdout has only the events. Resolves with what it
// printed to stdout, and rejects with all its output when it fails.
function npm(dir, args) {
    emitExec('npm', args)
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

function copyTemplate(dir, dirs, executable, args, id) {
    for (const folder of dirs)
        cpSync(folder, dir, { recursive: true, filter: (source) => copiesFile(folder, source) })
    // npm drops .gitignore when packing the CLI, so the template ships it as "gitignore".
    renameSync(join(dir, 'gitignore'), join(dir, '.gitignore'))
    for (const [file, escapeName] of Object.entries(TEMPLATED_FILES)) {
        const path = join(dir, file)
        const content = readFileSync(path, 'utf8')
            .replaceAll('{{title}}', escapeName(args.title))
            .replaceAll('{{executable}}', executable)
            .replaceAll('{{app-id}}', args['app-id'])
        writeFileSync(path, content)
    }
    for (const [file, content] of Object.entries(generatedFiles(args, id))) {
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
            'Creates a new project. Its result has the options, the id of the project and its directory.',
    })
    const args = resolveArgs(ARGS, flags)

    // The iOS executable is named after the game, whatever the directory is called.
    const executable = slug(args.title)
    if (!executable) {
        fail(`The title needs at least one letter or digit: ${args.title}`, {
            code: 'invalid_arg',
            exitCode: 2,
            arg: 'title',
        })
    }
    // Before anything is written, so that a combination without a template leaves nothing behind.
    const { dirs, error, arg } = templateDirs(args)
    if (error) fail(error, { code: 'invalid_arg', exitCode: 2, arg })
    const dir = resolve(args.dir)
    const id = randomUUID()

    await step('Copying template', async () => copyTemplate(dir, dirs, executable, args, id))
    // So that uno knows it, by its id, from now on, also when it is not open in the TUI.
    rememberProject(dir)

    try {
        await step('Installing dependencies', () => installDependencies(dir, dirs, args))
    } catch (installError) {
        // A missing version is our own error, already worded; anything else comes from npm,
        // whose output says what went wrong. The project is not usable without its dependencies.
        if (installError instanceof CommandError) throw installError
        fail('npm install failed.', {
            hint: `Run "npm install ${UNO_PACKAGES.join(' ')}" in ${dir} when the problem is fixed.`,
            output: installError.message,
        })
    }

    return { ...args, id, dir }
}

run(main)
