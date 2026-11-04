import path from 'node:path'
import process from 'node:process'
import ts from 'typescript'

const cwd = process.cwd()
const overrideEntry = process.env.UNO_BUNDLE_ENTRY
const configPath = path.join(cwd, 'uno.config.json')
const tsconfigPath = path.join(cwd, 'tsconfig.json')

function fail(message) {
    console.error(message)
    process.exit(1)
}

function loadJsonConfig(filePath, label) {
    const readResult = ts.readConfigFile(filePath, ts.sys.readFile)
    if (readResult.error) {
        const host = {
            getCanonicalFileName: (fileName) => fileName,
            getCurrentDirectory: () => cwd,
            getNewLine: () => ts.sys.newLine,
        }
        const message = ts.formatDiagnosticsWithColorAndContext([readResult.error], host)
        fail(`Failed to read ${label}:\n${message}`)
    }

    return readResult.config
}

function resolveEntry() {
    if (typeof overrideEntry === 'string' && overrideEntry.length > 0) {
        const entryPath = path.resolve(cwd, overrideEntry)

        if (!ts.sys.fileExists(entryPath)) {
            fail(`Entry file not found: ${overrideEntry}`)
        }

        return entryPath
    }

    const unoConfig = loadJsonConfig(configPath, 'uno.config.json')
    const entry = unoConfig.entry

    if (typeof entry !== 'string' || entry.length === 0) {
        fail('`uno.config.json` must define a non-empty string `entry`.')
    }

    const entryPath = path.resolve(cwd, entry)
    if (!ts.sys.fileExists(entryPath)) {
        fail(`Entry file not found: ${entry}`)
    }

    return entryPath
}

function loadTsOptions() {
    const tsconfig = loadJsonConfig(tsconfigPath, 'tsconfig.json')
    const parsed = ts.parseJsonConfigFileContent(tsconfig, ts.sys, cwd)

    if (parsed.errors.length > 0) {
        const host = {
            getCanonicalFileName: (fileName) => fileName,
            getCurrentDirectory: () => cwd,
            getNewLine: () => ts.sys.newLine,
        }
        const message = ts.formatDiagnosticsWithColorAndContext(parsed.errors, host)
        fail(`Invalid tsconfig.json:\n${message}`)
    }

    return parsed
}

function runTypecheck(entryPath, parsedTsconfig) {
    const rootNames = new Set(parsedTsconfig.fileNames)
    rootNames.add(entryPath)

    const program = ts.createProgram([...rootNames], {
        ...parsedTsconfig.options,
        noEmit: true,
    })
    const diagnostics = ts.getPreEmitDiagnostics(program)

    if (diagnostics.length === 0) {
        console.log(`Typecheck passed: ${path.relative(cwd, entryPath)}`)
        return
    }

    const host = {
        getCanonicalFileName: (fileName) => fileName,
        getCurrentDirectory: () => cwd,
        getNewLine: () => ts.sys.newLine,
    }
    const message = ts.formatDiagnosticsWithColorAndContext(diagnostics, host)
    fail(message)
}

const entryPath = resolveEntry()
const parsedTsconfig = loadTsOptions()
runTypecheck(entryPath, parsedTsconfig)
