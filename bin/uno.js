#!/usr/bin/env node
// Driver: picks the command script in commands/ and runs it with the remaining arguments, or
// opens the TUI when there is no command. Like the commands, it prints NDJSON (see lib/output.js),
// unless stdout is a terminal: then it prints their events as text for people (see tui/print.js).
// UNO_OUTPUT=ndjson or UNO_OUTPUT=human picks one whatever stdout is.
//
//   uno                             → tui/main.jsx, in the current folder  (in a terminal)
//   uno <command> <subcommand> ...  → commands/<command>-<subcommand>.js ...  (if it exists)
//   uno <command> ...               → commands/<command>.js ...
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { eachLine, emit, setOutput } from '../lib/output.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COMMANDS_DIR = join(ROOT, 'commands')
const TUI_DIR = join(ROOT, 'tui')

// A script with a dash is a subcommand when the part before it is a command of its own, like
// run-ios.js of run.js, and else a command with a dash in its name, like app-id.js.
// The commands in the order of the docs (skills/uno-cli/commands/meta.json, which a test checks),
// and any other one after them, by name.
const ORDER = ['create', 'run', 'bundle', 'build', 'submit', 'credentials', 'builds', 'devices', 'doctor', 'symbolicate', 'app-id']

function commands() {
    const names = readdirSync(COMMANDS_DIR)
        .filter((file) => file.endsWith('.js'))
        .map((file) => file.slice(0, -3))
    const rank = (name) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length)
    return names
        .map((name) => {
            const [parent] = name.split('-')
            return name.includes('-') && names.includes(parent) ? name.replace('-', ' ') : name
        })
        .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

// The description of a command, which its --help gives: each script runs at once, so it takes
// about as long as the slowest one.
function describe(name) {
    const [script, scriptArgs] = resolveCommand(name.split(' '))
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [script, ...scriptArgs, '--help'], {
            stdio: ['ignore', 'pipe', 'ignore'],
            env: { ...process.env, UNO_OUTPUT: 'ndjson' },
        })
        let description = null
        eachLine(child.stdout, (text) => {
            try {
                const event = JSON.parse(text)
                if (event.type === 'result') description = event.data?.description ?? null
            } catch {}
        })
        child.on('error', () => resolve(null))
        child.on('close', () => resolve(description))
    })
}

async function printHelp() {
    const names = commands()
    const descriptions = await Promise.all(names.map(describe))
    emit('result', {
        data: {
            command: 'uno',
            version: `uno/${version()} ${process.platform}-${process.arch} node-${process.version}`,
            description:
                'Without a command, in a terminal, uno opens its TUI in the current folder. "uno <command> --help" gives the options of each command.',
            commands: names.map((name, i) => ({ command: `uno ${name}`, description: descriptions[i] })),
            args: [
                {
                    name: 'help',
                    flag: '--help',
                    short: '-h',
                    description: 'Gives this help.',
                    type: 'boolean',
                },
                {
                    name: 'version',
                    flag: '--version',
                    short: '-v',
                    description: 'Gives the version of uno.',
                    type: 'boolean',
                },
            ],
        },
    })
}

function version() {
    return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
}

// Whether to print text for people instead of NDJSON.
function human() {
    const output = process.env.UNO_OUTPUT
    if (output === 'human') return true
    if (output === 'ndjson') return false
    return Boolean(process.stdout.isTTY)
}

// Where the events of uno and of its command go as text: a writable stream of NDJSON lines.
async function humanOutput(args) {
    const { createPrinter } = await import('../tui/print.js')
    const printLine = createPrinter({ args, write: (text) => process.stdout.write(text) })
    let pending = ''
    return {
        write(chunk, callback) {
            const lines = (pending + chunk).split('\n')
            pending = lines.pop()
            for (const text of lines) printLine(text)
            callback?.()
            return true
        },
        printLine,
    }
}

// Runs a script and exits with its code. Ctrl+C reaches the script too, which closes the way it
// is meant to, so uno waits for it instead of ending before it. For people, its NDJSON goes
// through the printer, and NDJSON is what it gets told to print whatever stdout is.
function runAndExit(args, printer, restart) {
    const ignoreInterrupt = () => {}
    process.on('SIGINT', ignoreInterrupt)
    const stdio = ['inherit', printer ? 'pipe' : 'inherit', 'inherit']
    if (restart) stdio.push('ipc')
    const child = spawn(process.execPath, args, {
        stdio,
        env: { ...process.env, UNO_OUTPUT: 'ndjson' },
    })
    let restartDir
    if (restart) {
        child.on('message', (message) => {
            if (typeof message?.restart === 'string') restartDir = message.restart
        })
    }
    if (printer) eachLine(child.stdout, printer.printLine)
    child.on('error', (error) => {
        emit('error', { code: 'internal', message: error.message })
        process.exit(1)
    })
    child.on('close', (code, signal) => {
        process.off('SIGINT', ignoreInterrupt)
        if (code === 0 && restartDir) return restart(restartDir)
        process.exit(code ?? (signal ? 128 + signalNumber(signal) : 1))
    })
}

function signalNumber(signal) {
    return { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15 }[signal] ?? 0
}

// The TUI is JSX, which tui/jsx.js compiles while Node loads it; it runs in the folder given.
function openTui(dir = process.cwd()) {
    const loader = pathToFileURL(join(TUI_DIR, 'jsx.js')).href
    runAndExit(['--import', loader, join(TUI_DIR, 'main.jsx'), dir], null, openTui)
}

function resolveCommand([command, subcommand, ...rest]) {
    const nested = join(COMMANDS_DIR, `${command}-${subcommand}.js`)
    if (subcommand && existsSync(nested)) {
        return [nested, rest]
    }
    const single = join(COMMANDS_DIR, `${command}.js`)
    if (existsSync(single)) {
        return [single, subcommand === undefined ? rest : [subcommand, ...rest]]
    }
    return [null, []]
}

async function main() {
    const args = process.argv.slice(2)
    // The TUI needs a terminal to draw on and to read keys from: without one, like in a pipe or
    // on CI, uno prints its help instead.
    if (args.length === 0 && process.stdin.isTTY && process.stdout.isTTY) {
        openTui()
        return
    }
    const printer = human() ? await humanOutput(args) : null
    if (printer) setOutput(printer)
    if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
        await printHelp()
        return
    }
    if (args[0] === '-v' || args[0] === '--version') {
        emit('result', { data: { version: version() } })
        return
    }
    const [script, scriptArgs] = resolveCommand(args)
    if (!script) {
        emit('error', {
            code: 'usage',
            message: `Unknown command: ${args.join(' ')}`,
            commands: commands().map((name) => `uno ${name}`),
            hint: 'Run "uno --help" to see the commands.',
        })
        process.exitCode = 2
        return
    }
    runAndExit([script, ...scriptArgs], printer)
}

main()
