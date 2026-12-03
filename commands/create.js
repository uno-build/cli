// Creates a new project: copies templates/base and templates/engines/<engine> over it, fills in the files that depend on the options
// and installs the dependencies. "uno create --help" lists the options, generated from ARGS.
import { chmodSync, cpSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CommandError, fail, parseFlags, resolveArgs, run } from '../lib/args.js'
import { step } from '../lib/output.js'
import { rememberProject } from '../lib/projects.js'
import { slug } from '../lib/text.js'
import { writeXcodeEnv } from './build/ios/xcode.mjs'
import { ARGS } from './create/args.mjs'

// The questions live in create/args.mjs, which the TUI asks too.
export { ARGS }

// The ui options that are a component framework, written to uno.config.json as components.
const UI_FRAMEWORKS = ['react', 'vue', 'solid']

// The packages each ui option adds to the project; an option missing here adds nothing. Those of
// each engine are in its template.json. Their versions are not kept here: @uno.build/ui declares
// the ones uno is built for as its peerDependencies, and they are taken from there.
const UI_PACKAGES = {
    react: ['react', 'react-reconciler', '@types/react'],
}

const TEMPLATES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates')
const TEMPLATE_DIR = join(TEMPLATES_DIR, 'base')
// templates/engines/<engine>, then templates/ui/<ui>, are copied over templates/base, replacing
// the files they have in common, all but their template.json, which says what else each needs:
//   copy: { "<destination in the project>": "<source relative to templates/>" }, the files it
//     shares with others, like templates/shared/assets/fox.glb.
//   packages: the packages it installs.
//   sameVersionAs: { "<package>": "<package>" }, the packages that @uno.build/ui does not use, so
//     they are not among its peerDependencies, and that go at the version of one that is.
// A folder without one copies its files only and installs nothing.
const ENGINES_DIR = join(TEMPLATES_DIR, 'engines')
// Each one has src/ui.ts, which main.ts imports, with init() and update(). The ui options that
// have no folder yet, the frameworks, take that of none, whose functions do nothing.
const UIS_DIR = join(TEMPLATES_DIR, 'ui')
const TEMPLATE_FILE = 'template.json'
// Template files with {{title}}, {{executable}} and {{app-id}} placeholders, and how each escapes the title.
const TEMPLATED_FILES = {
    'platforms/ios/Info.plist': escapeXml,
    'platforms/ios/App.xcodeproj/project.pbxproj': escapeXml,
    'platforms/ios/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme': escapeXml,
    'platforms/android/settings.gradle': escapeXml,
    'platforms/android/app/build.gradle': escapeXml,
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
    const templates = templateDirs(args).map(readTemplate)
    const names = [
        ...templates.flatMap((template) => template.packages ?? []),
        ...(UI_PACKAGES[args.ui] ?? []),
    ]
    if (names.length === 0) return {}
    const peers = JSON.parse(
        await npm(dir, ['view', '@uno.build/ui', 'peerDependencies', '--json']),
    )
    const sameVersionAs = Object.assign({}, ...templates.map((t) => t.sameVersionAs ?? {}))
    const version = (name) => peers[sameVersionAs[name] ?? name]
    const missing = names.filter((name) => !version(name))
    if (missing.length > 0)
        fail(
            `@uno.build/ui has no version for ${missing.join(', ')}. Add it to its peerDependencies.`,
        )
    return Object.fromEntries(names.map((name) => [name, version(name)]))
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

function generatedFiles(args, id) {
    const pkg = {}
    // id names the project for good: its credentials in ~/.uno/credentials, and the cloud, are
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

// The folders copied over templates/base, in order: that of the engine, then that of the ui.
function templateDirs(args) {
    const uiDir = join(UIS_DIR, args.ui)
    return [join(ENGINES_DIR, args.engine), existsSync(uiDir) ? uiDir : join(UIS_DIR, 'none')]
}

// <folder>/template.json, or {} when the folder has none.
function readTemplate(folder) {
    const path = join(folder, TEMPLATE_FILE)
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
}

// Copies a template folder, without its template.json, then each file of its copy. A source that
// does not exist is an error here, rather than a file the game misses when it runs.
function copyTemplateDir(dir, folder) {
    cpSync(folder, dir, {
        recursive: true,
        filter: (source) => source !== join(folder, TEMPLATE_FILE),
    })
    for (const [destination, source] of Object.entries(readTemplate(folder).copy ?? {})) {
        const from = join(TEMPLATES_DIR, source)
        if (!existsSync(from))
            fail(
                `${relative(TEMPLATES_DIR, folder)}/${TEMPLATE_FILE} copies ${source}, which does not exist.`,
            )
        cpSync(from, join(dir, destination), { recursive: true })
    }
}

function copyTemplate(dir, executable, args, id) {
    cpSync(TEMPLATE_DIR, dir, { recursive: true })
    for (const folder of templateDirs(args)) copyTemplateDir(dir, folder)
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
    const dir = resolve(args.dir)
    const id = randomUUID()

    await step('Copying template', async () => copyTemplate(dir, executable, args, id))
    // So that uno knows it, by its id, from now on, also when it is not open in the TUI.
    rememberProject(dir)

    const packages = unoPackages(args)
    try {
        await step('Installing dependencies', () => installDependencies(dir, args))
    } catch (installError) {
        // A missing version is our own error, already worded; anything else comes from npm,
        // whose output says what went wrong. The project is not usable without its dependencies.
        if (installError instanceof CommandError) throw installError
        fail('npm install failed.', {
            hint: `Run "npm install ${packages.join(' ')}" in ${dir} when the problem is fixed.`,
            output: installError.message,
        })
    }

    return { ...args, id, dir }
}

run(main)
