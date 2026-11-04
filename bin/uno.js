#!/usr/bin/env node
// Driver: picks the command script in commands/ and runs it with the remaining arguments.
//
//   uno <command> <subcommand> ...  → commands/<command>-<subcommand>.js ...  (if it exists)
//   uno <command> ...               → commands/<command>.js ...
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const COMMANDS_DIR = join(ROOT, 'commands')

function printHelp() {
    const commands = readdirSync(COMMANDS_DIR)
        .filter((file) => file.endsWith('.js'))
        .map((file) => file.slice(0, -3).replace('-', ' '))
    console.log(
        `Usage: uno <command> [args...]\n\nCommands:\n${commands.map((c) => `  ${c}`).join('\n')}`,
    )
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

function main() {
    const args = process.argv.slice(2)
    if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
        printHelp()
        return
    }
    if (args[0] === '-v' || args[0] === '--version') {
        console.log(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version)
        return
    }
    const [script, scriptArgs] = resolveCommand(args)
    if (!script) {
        console.error(`Unknown command: ${args.join(' ')}\n`)
        printHelp()
        process.exit(1)
    }
    const result = spawnSync(process.execPath, [script, ...scriptArgs], { stdio: 'inherit' })
    process.exit(result.status ?? 1)
}

main()
