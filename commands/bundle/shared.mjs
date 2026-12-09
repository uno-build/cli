import path from 'node:path'
import ts from 'typescript'
import { emitExec, exec, fail } from '../../lib/output.js'

export { fail }

export function createDiagnosticsHost(cwd) {
    return {
        getCanonicalFileName: (fileName) => fileName,
        getCurrentDirectory: () => cwd,
        getNewLine: () => ts.sys.newLine,
    }
}

export function loadJsonConfig(cwd, filePath, label) {
    const readResult = ts.readConfigFile(filePath, ts.sys.readFile)
    if (readResult.error) {
        const message = ts.formatDiagnostics([readResult.error], createDiagnosticsHost(cwd))
        fail(`Failed to read ${label}: ${message.trim()}`)
    }

    return readResult.config
}

export function loadTsOptions(cwd, tsconfigPath) {
    const tsconfig = loadJsonConfig(cwd, tsconfigPath, 'tsconfig.json')
    const parsed = ts.parseJsonConfigFileContent(tsconfig, ts.sys, cwd)

    if (parsed.errors.length > 0) {
        const message = ts.formatDiagnostics(parsed.errors, createDiagnosticsHost(cwd))
        fail(`Invalid tsconfig.json: ${message.trim()}`)
    }

    return parsed.options
}

export function resolveEsbuildTarget(tsTarget) {
    if (tsTarget === undefined) {
        return undefined
    }

    const targetMap = new Map([
        [ts.ScriptTarget.ES2015, 'es2015'],
        [ts.ScriptTarget.ES2016, 'es2016'],
        [ts.ScriptTarget.ES2017, 'es2017'],
        [ts.ScriptTarget.ES2018, 'es2018'],
        [ts.ScriptTarget.ES2019, 'es2019'],
        [ts.ScriptTarget.ES2020, 'es2020'],
        [ts.ScriptTarget.ES2021, 'es2021'],
        [ts.ScriptTarget.ES2022, 'es2022'],
        [ts.ScriptTarget.ES2023, 'es2023'],
        [ts.ScriptTarget.ES2024, 'es2024'],
        [ts.ScriptTarget.ESNext, 'esnext'],
    ])

    const esbuildTarget = targetMap.get(tsTarget)
    if (!esbuildTarget) {
        fail(`Unsupported TypeScript target for esbuild: ${ts.ScriptTarget[tsTarget]}`)
    }

    return esbuildTarget
}

// Runs a tool with its output as output events (see exec of lib/output.js), and fails when it
// does.
export async function runCommand(cwd, command, args, { source = path.basename(command) } = {}) {
    emitExec(command, args)
    const { code } = await exec(command, args, { cwd, source })
    if (code !== 0) fail(`${source} failed with exit code ${code}.`)
}
