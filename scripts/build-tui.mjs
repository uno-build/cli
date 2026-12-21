import { build } from 'esbuild'
import { accessSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'))

// Bundle Vercel TUI so end users don't need its Node 24 development tools.
// Shared modules stay in place for their relative asset and command paths.
const { metafile } = await build({
    metafile: true,
    entryPoints: ['tui/main.ts'],
    outfile: 'dist/tui.js',
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // Match resolved paths so ./lib inside tui/ is rebased from dist/ correctly.
    external: [
        ...['commands', 'lib', 'tui/lib'].map((dir) => resolve(dir, '*')),
        ...Object.keys(dependencies),
    ],
    banner: { js: '// Includes Vercel Labs TUI (Apache-2.0). See LICENSE.' },
})

// Check relative imports from the emitted file, including those only loaded on demand.
for (const [file, output] of Object.entries(metafile.outputs)) {
    for (const { path } of output.imports) {
        if (path.startsWith('.')) accessSync(resolve(dirname(file), path))
    }
}
