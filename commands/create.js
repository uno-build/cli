// Creates a new project: copies templates/basic and generates the files that depend on the name.
//
// Usage: uno create <name>
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEMPLATE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'basic')
// Installed with npm install, which saves each one pinned to its current version (^x.y.z).
// Template files with {{name}} and {{bundleId}} placeholders.
const TEMPLATED_FILES = ['platforms/ios/Info.plist']
const DEPENDENCIES = ['@uno.build/runtime', '@uno.build/ui']
// const DEV_DEPENDENCIES = ['esbuild']

function npmInstall(dir, args) {
    const result = spawnSync('npm', ['install', ...args], { cwd: dir, stdio: 'inherit' })
    if (result.error || result.status !== 0) {
        console.error(`✖ npm install failed. Run "npm install ${args.join(' ')}" when the problem is fixed.\n`)
    }
}

// Bundle identifiers allow only letters, digits, hyphens and periods.
function bundleId(name) {
    return `com.example.${name.toLowerCase().replaceAll('_', '-')}`
}

function generatedFiles(name) {
    const pkg = { private: true }
    const config = {
        entry: 'src/main.ts',
        assets: 'assets/',
        dist: 'dist/',
        // engine: 'hermes',
        // components: 'react',
        orientation: 'any',
        // window: { title: name, width: 1280, height: 720, fullscreen: false },
        bundles: {
            native: { output: 'bundle/native.js', format: 'esm', minify: true },
            web: { output: 'bundle/web.js', format: 'esm', minify: true },
        },
    }
    return {
        'package.json': JSON.stringify(pkg, null, 4) + '\n',
        'uno.config.json': JSON.stringify(config, null, 4) + '\n',
    }
}

function main() {
    const [name] = process.argv.slice(2)
    if (!name) {
        console.error('Usage: uno create <name>')
        process.exit(1)
    }
    if (!/^[a-zA-Z][\w-]*$/.test(name)) {
        console.error(`Invalid project name: ${name}`)
        process.exit(1)
    }
    const dir = resolve(name)
    if (existsSync(dir) && readdirSync(dir).length > 0) {
        console.error(`Directory ${dir} already exists and is not empty.`)
        process.exit(1)
    }

    cpSync(TEMPLATE_DIR, dir, { recursive: true })
    // npm drops .gitignore when packing the CLI, so the template ships it as "gitignore".
    renameSync(join(dir, 'gitignore'), join(dir, '.gitignore'))
    for (const file of TEMPLATED_FILES) {
        const path = join(dir, file)
        const content = readFileSync(path, 'utf8')
            .replaceAll('{{name}}', name)
            .replaceAll('{{bundleId}}', bundleId(name))
        writeFileSync(path, content)
    }
    for (const [file, content] of Object.entries(generatedFiles(name))) {
        writeFileSync(join(dir, file), content)
    }

    npmInstall(dir, DEPENDENCIES)
    // npmInstall(dir, ['--save-dev', ...DEV_DEPENDENCIES])

    console.log(`✔ Project created in ${dir}\n\n  cd ${name}\n`)
}

main()
