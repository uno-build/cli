import { symbols } from './symbols.js'
// The events of the commands of uno (see lib/output.js) as the lines of a log, for people: each
// line is { pieces, kind }, its pieces being { text, fg, bold, href } in the colours of the design
// system, and kind the colour of the pieces without one (see LogView). A piece with href is a link
// to it, which LogView shows in the blue of the links of the web and opens with a click. The commands print no
// colours: the look is all here.
import { homedir } from "node:os"
import path from "node:path"
import { isProvisional } from "../../lib/provisional.js"
import { formatBytes } from "../../lib/text.js"
import { theme } from "./theme.js"

export { formatBytes }

export function buildArtifact(data) {
    if (data.dmg) return data.dmg
    if (data.signing === "developer-id") return data.zip
    return data.pkg ?? data.ipa ?? data.app ?? data.aab ?? data.apk ?? data.dir
}

// The colour of each kind of line, for its pieces without one of their own: what was run, what the
// command prints, its notes, warnings, what went well and errors.
export const KIND_COLORS = {
    command: theme.text.tertiary,
    out: theme.text.secondary,
    note: theme.text.tertiary,
    warn: theme.status.warning,
    success: theme.status.success,
    error: theme.status.danger,
}

const muted = (text) => ({ text, fg: theme.text.tertiary })
const guide = (text) => ({ text, fg: theme.text.disabled })
const plain = (text) => ({ text })

// A value as the shell takes it, for commands in a log: My Game → 'My Game'.
export function shellQuote(value) {
    const text = String(value)
    return /^[\w@%+=:,./~-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`
}

// Splits text into plain strings and { url } parts for any http(s) URLs in it, leaving trailing
// punctuation out of the URL.
export function splitUrls(text) {
    const parts = []
    let last = 0
    for (const match of String(text).matchAll(/https?:\/\/[^\s<>()]+/g)) {
        const url = match[0].replace(/[.,;:!?]+$/, "")
        if (match.index > last) parts.push(text.slice(last, match.index))
        parts.push({ url })
        last = match.index + url.length
    }
    if (last < text.length) parts.push(text.slice(last))
    return parts
}

const hintPieces = (hint) =>
    splitUrls(`  ${hint}`).map((part) => (typeof part === "string" ? part : { text: part.url, href: part.url }))

// A line of a kind, of pieces or texts, a text being a piece without a colour of its own.
export function line(kind, ...pieces) {
    return {
        kind,
        pieces: pieces
            .flat()
            .map((piece) => (typeof piece === "string" ? { text: piece } : piece))
            .filter((piece) => piece && piece.text !== ""),
    }
}

// A path as short as it reads from the folder of the project.
function shortPath(cwd, file) {
    if (!cwd) return file
    const relative = path.relative(cwd, file)
    return relative && !relative.startsWith("..") ? relative : file
}

// Shortens an absolute path inside cwd or under the home folder, also after key= in a flag like
// -Puno.config=/path/to/uno.config.json.
function shortArg(cwd, value) {
    const text = String(value)
    const home = homedir()
    const shorten = (file) => {
        if (!file || !path.isAbsolute(file)) return file
        if (cwd) {
            const relative = path.relative(cwd, file)
            if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) return relative
        }
        if (file === home) return "~"
        if (file.startsWith(`${home}${path.sep}`)) return `~${file.slice(home.length)}`
        return file
    }
    if (path.isAbsolute(text)) return shorten(text)
    const eq = text.indexOf("=")
    if (eq > 0 && path.isAbsolute(text.slice(eq + 1))) {
        return `${text.slice(0, eq + 1)}${shorten(text.slice(eq + 1))}`
    }
    return text
}

function formatCommand(command, args = [], cwd) {
    const parts = [command, ...args].map((arg) => shellQuote(shortArg(cwd, arg)))
    return `$ ${parts.join(" ")}`
}

// An external command run inside a command of uno, as $ <command> <args>, with paths shortened.
export function execLine(event, cwd) {
    return line("command", formatCommand(event.command, event.args, cwd))
}

// A file written by a step, with its size, optional gzip size, and optional module breakdown
// indented beneath it as a subtree.
export function artifactLines(event, cwd) {
    const size = event.size === undefined ? null : formatBytes(event.size)
    const gzip = event.gzip === undefined ? "" : ` (${formatBytes(event.gzip)} gzip)`
    const lines = [
        line(
            "out",
            { text: shortPath(cwd, event.file), fg: theme.text.primary },
            size ? muted(`  ${size}${gzip}`) : null,
        ),
    ]
    const modules = (event.modules ?? []).filter((mod) => mod.size > 0)
    const total = modules.reduce((sum, mod) => sum + mod.size, 0)
    if (total === 0) return lines
    const rows = modules.map((mod) => ({
        name: mod.name,
        size: formatBytes(mod.size),
        share: `${((mod.size / total) * 100).toFixed(1)}%`,
    }))
    const nameWidth = Math.max(...rows.map((row) => row.name.length))
    const sizeWidth = Math.max(...rows.map((row) => row.size.length))
    const shareWidth = Math.max(...rows.map((row) => row.share.length))
    for (const [index, row] of rows.entries()) {
        const branch = index === rows.length - 1 ? "└─ " : "├─ "
        lines.push(
            line(
                "out",
                guide(branch),
                plain(row.name.padEnd(nameWidth)),
                muted(`  ${row.size.padStart(sizeWidth)}  ${row.share.padStart(shareWidth)}`),
            ),
        )
    }
    return lines
}

// Adds tree-guide prefixes (├─ , └─ , │  ) to a line at its position in a step tree.
// ancestors is a list of booleans saying whether each ancestor above the direct parent is the last
// child of its own parent; last says whether this item is the last child of its direct parent.
export function treeLine(shown, ancestors, last, continuation = false) {
    const prefix =
        ancestors.map((isLast) => (isLast ? "   " : "│  ")).join("") +
        (continuation ? (last ? "   " : "│  ") : last ? "└─ " : "├─ ")
    return { kind: shown.kind, pieces: [guide(prefix), ...shown.pieces] }
}

// A time in milliseconds since the epoch as hh:mm:ss.mmm of the local time.
export function timeText(time) {
    const date = new Date(time)
    const pad = (value, length = 2) => String(value).padStart(length, "0")
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

// A date as the TUI shows it, in the local time: 2026-12-03 10:22, like when a build started or an
// upload to Apple, or without time: 2026-12-03, like when a certificate expires.
export function dateText(iso, { time = true } = {}) {
    const date = new Date(iso)
    const pad = (value) => String(value).padStart(2, "0")
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    return time ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}` : day
}

// A time in milliseconds as a log says how long something took: 38 ms, 4.2 s, 2 min 5 s.
export function durationText(ms) {
    if (ms < 1000) return `${Math.round(ms)} ms`
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
    const seconds = Math.round(ms / 1000)
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

// A step, as it starts and as it ends: one line, which the runner changes in place. Once it ends,
// like the tool calls of pine: the mark in the colour of how it went, the title, and how
// long it took, ms, in grey, when the runner timed it.
export function stepLine({ title, status, ms }) {
    const took = !ms ? null : muted(`  ${durationText(ms)}`)
    if (status === "done") return line("success", `${symbols.success} `, { text: title, fg: theme.text.primary }, took)
    if (status === "fail") return line("error", `${symbols.failure} `, title, took)
    return line("note", `${symbols.pending} ${title}`)
}

// The frames of a stack, under the line they belong to.
function stackLines(stack, kind) {
    return (stack ?? []).map((frame) =>
        line(kind, muted("    at "), plain(frame.function), muted(` (${frame.native ? "native" : `${frame.file}:${frame.line}:${frame.column}`})`)),
    )
}

// A log of the app: its time, its level when it is not a plain log, the text, and the frames of
// its stack and of its causes.
function logLines(event) {
    const kind = event.level === "error" ? "error" : event.level === "warn" ? "warn" : "out"
    const level = ["log", "info"].includes(event.level) ? "" : `${event.level} `
    const lines = [
        line(
            kind,
            event.time ? muted(`${timeText(event.time)} `) : null,
            event.prefix ? muted(`${event.prefix} `) : null,
            level ? { text: level, bold: true } : null,
            plain(event.text),
        ),
        ...stackLines(event.stack, kind),
    ]
    for (const cause of event.causes ?? []) {
        lines.push(line(kind, muted("  Caused by: "), plain(cause.text)), ...stackLines(cause.stack, kind))
    }
    return lines
}

// Where an error of a tool or of a bundle is, before its text.
function whereText({ file, line: line_number, column }) {
    return file ? `${file}:${line_number}:${column}: ` : ""
}

// The text of an error in the list of an error event: { text } of a tool or a bundle, with where
// it is, { message, code } of Apple, or a text.
function errorText(error) {
    if (typeof error !== "object" || error === null) return String(error)
    const text = error.text ?? error.message ?? JSON.stringify(error)
    return `${whereText(error)}${text}${error.code && error.message ? ` (${error.code})` : ""}`
}

const DOCTOR_HINTS = {
    "Android SDK": "Install the Android SDK or set ANDROID_HOME to its folder.",
    adb: "Install Android SDK Platform-Tools in the SDK Manager.",
    JDK: "Install a compatible JDK or set JAVA_HOME to one.",
    macOS: "Use a Mac to build for iOS.",
    Xcode: "Install Xcode and open it to finish setup.",
    xcrun: "Select Xcode in Settings → Locations → Command Line Tools.",
}

const HOST_PLATFORMS = {
    darwin: "macOS",
    linux: "Linux",
    win32: "Windows",
}

// Both a successful result and a not_ready error contain the complete set of checks.
function doctorLines(checks, { platform, arch, node, cli, config } = {}) {
    const lines = []
    if (platform || typeof config === "boolean") {
        lines.push(line("out", { text: "Environment", fg: theme.text.primary, bold: true }))
        if (platform) {
            const host = HOST_PLATFORMS[platform] ?? platform
            const rest = [
                arch && `(${arch})`,
                node && `Node ${node}`,
                cli && `uno ${cli}`,
            ].filter(Boolean)
            lines.push(
                line(
                    "out",
                    "  ",
                    plain(host),
                    ...(rest.length ? [muted(` ${rest.join(" · ")}`)] : []),
                ),
            )
        }
        if (typeof config === "boolean") {
            lines.push(
                config
                    ? line("out", "  ", { text: symbols.success, fg: theme.status.success }, " ", plain("uno.config.json"))
                    : line("out", muted("  - no uno.config.json")),
            )
        }
    }
    const labelWidth = Math.max(0, ...checks.map((check) => check.label.length))
    for (const [name, group] of Map.groupBy(checks, (check) => check.platform)) {
        const passed = group.filter((check) => check.passed).length
        const title = ({ android: "Android", ios: "iOS", macos: "macOS" })[name] ?? name
        if (lines.length) lines.push(line("out"))
        const fg = passed === group.length ? theme.status.success : theme.status.danger
        lines.push(
            line("out", { text: title, fg: theme.text.primary, bold: true }, "  ", { text: `${passed}/${group.length}`, fg }),
        )
        for (const check of group) {
            const mark = check.passed
                ? { text: symbols.success, fg: theme.status.success }
                : { text: symbols.failure, fg: theme.status.danger }
            const pad = check.version ? " ".repeat(labelWidth - check.label.length + 2) : ""
            lines.push(
                line(
                    "out",
                    "  ",
                    mark,
                    " ",
                    plain(check.label),
                    ...(check.version ? [muted(`${pad}${check.version}`)] : []),
                ),
            )
            if (!check.passed) {
                const hint = DOCTOR_HINTS[check.label.startsWith("JDK") ? "JDK" : check.label]
                if (hint) lines.push(line("note", `    ${hint}`))
            }
        }
    }
    return lines
}

// The fields of an error event that its lines say; the rest go under them, as they are.
const ERROR_FIELDS = ["type", "message", "errors", "log", "output", "checks", "options", "hint"]

function errorLines(event) {
    if (event.code === "not_ready" && event.checks?.length) return doctorLines(event.checks, event)
    const lines = [line("error", { text: `${symbols.failure} ${event.message}`, bold: true })]
    const errors = event.errors ?? []
    // The first error is in the message already, most of the time.
    const said = errors.length > 0 && event.message?.includes(errors[0]?.text ?? errors[0]?.message ?? errors[0])
    for (const error of errors.slice(said ? 1 : 0)) lines.push(line("error", `  ${errorText(error)}`))
    if (event.log) lines.push(...logLines(event.log).slice(1))
    for (const text of String(event.output ?? "").split("\n").filter(Boolean)) lines.push(line("out", muted(`  ${text}`)))
    for (const check of event.checks ?? []) lines.push(line(check.passed ? "success" : "error", `  ${check.passed ? symbols.success : symbols.failure} ${check.label}`))
    // The message of an invalid one lists them already.
    if (event.options?.length && !/\(options: /.test(event.message)) {
        lines.push(line("note", `  Options: ${event.options.map((option) => option.label ? `${option.value} (${option.label})` : option.value).join(", ")}`))
    }
    if (event.hint) lines.push(line("note", hintPieces(event.hint)))
    lines.push(...restLines(event, ERROR_FIELDS, "  "))
    return lines
}

// The value of a flag in the arguments of a command, like the type of uno credentials.
function flagOf(args, name) {
    const index = args.indexOf(`--${name}`)
    return index === -1 ? undefined : args[index + 1]
}

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

// The credentials of each --type of uno credentials, as its result has them and as people name them.
const CREDENTIALS = {
    keystore: { key: "keystores", one: "keystore" },
    certificate: { key: "certificates", one: "certificate" },
    profile: { key: "profiles", one: "provisioning profile" },
    "api-key": { key: "apiKeys", one: "App Store Connect API key" },
    "service-account-key": { key: "serviceAccountKeys", one: "Google service account key" },
}

// What a command made, in its result, as the lines over it, which say it as people would: by the
// command, the first word of its arguments, with its paths from cwd, the folder it ran in. Each
// returns { lines, shown }, shown being the fields of the result that its lines say all of, which
// the whole result under them leaves out (see resultLines).
const RESULTS = {
    create: (data, cwd) => ({ lines: [line("success", `${symbols.success} Created ${data.title} in ${shortPath(cwd, data.dir)}`)] }),
    // Set, with whether Apple has it in the team now, or said.
    "app-id": (data) =>
        "previous" in data
            ? {
                  lines: [
                      line(
                          "success",
                          `${symbols.success} App id ${data.appId}`,
                          muted(
                              data.apple
                                  ? `  ${data.apple.registered ? "registered in" : "already in"} the team ${data.apple.team ?? "of the key"}`
                                  : "  not asked to Apple",
                          ),
                      ),
                  ],
                  shown: ["appId", "previous", "platforms", "apple"],
              }
            : {
                  lines: [
                      ["iOS bundle ID", data.ios],
                      ["Android application ID", data.android],
                  ].filter(([, id]) => id).map(([label, id]) =>
                      line("out", muted(label.padEnd(24)), { text: id, bold: true }, isProvisional(id) && muted("  (provisional)")),
                  ),
                  shown: ["appId", "ios", "android", "provisional"],
              },
    bundle: (data, cwd) => ({
        lines: data.bundles.map((bundle) => line("success", `${symbols.success} Bundled ${bundle.platform}`, muted(`  ${shortPath(cwd, bundle.entry)}`))),
    }),
    build: (data, cwd) => ({
        lines: [line("success", `${symbols.success} Built ${shortPath(cwd, buildArtifact(data))}`)],
    }),
    // Where the build went, and whether Apple has processed it, with --wait, or still is, or the track of Google Play
    // it is in; or, with --action list, how many builds App Store Connect has of the app, or releases Google Play has.
    submit: (data, cwd) => ({
        lines: data.releases
            ? [line("success", `${symbols.success} ${plural(data.releases.length, "release")} of ${data.app.packageName} in Google Play`)]
            : data.builds
            ? [line("success", `${symbols.success} ${plural(data.builds.length, "build")} of ${data.app.name} in App Store Connect`)]
            : data.versionCode
            ? [
                  line("success", `${symbols.success} Uploaded ${shortPath(cwd, data.aab)}`, muted(`  ${data.app.packageName} (${data.versionCode})`)),
                  line("note", `  ${data.message}`),
              ]
            : [
                  line("success", `${symbols.success} Uploaded ${shortPath(cwd, data.ipa)}`, muted(`  ${data.bundleId} ${data.version} (${data.buildNumber})`)),
                  line(
                      "note",
                      data.state
                          ? "  Apple has processed it: it is in TestFlight."
                          : `  Apple is processing it, which takes up to half an hour · delivery ${data.deliveryId ?? "unknown"}`,
                  ),
              ],
    }),
    // What it did, with the credentials of its --type: how many it lists, or the one it made, exported or removed.
    credentials: (data, _cwd, args) => {
        const type = CREDENTIALS[flagOf(args, "type")] ?? CREDENTIALS.keystore
        const action = flagOf(args, "action")
        if (data.csr)
            return { lines: [line("success", `${symbols.success} Developer ID Application request ready for team ${data.team}`)] }
        if (action === "ensure")
            return { lines: [line("success", `${symbols.success} Mac App Store certificates ready for team ${data.team}`)] }
        if (action === "list") {
            const count = data[type.key].length
            return { lines: [line(count ? "success" : "note", `${count ? `${symbols.success} ` : ""}${plural(count, type.one)}`)] }
        }
        const done = { create: "Created", import: "Imported", export: "Exported", remove: "Removed" }[action] ?? "Done:"
        return { lines: [line("success", `${symbols.success} ${done} the ${type.one}`)] }
    },
    run: (data) => {
        const how = { closed: "The app closed", stopped: "Stopped", timeout: "Timed out", error: "Stopped on an error" }
        const counts = data.logs === undefined ? "" : ` · ${data.logs} logs, ${data.errors} errors`
        return { lines: [line("note", `${how[data.ended] ?? data.ended}${counts}`)] }
    },
    doctor: (data) => ({ lines: doctorLines(data.checks, data), shown: ["platform", "arch", "node", "cli", "config", "checks", "ready"] }),
    devices: (data) => ({
        lines: data.devices.map((device) =>
            line(
                "out",
                plain(device.name),
                muted(`  ${[device.platform, device.type, device.kind, device.os, device.booted && "booted"].filter(Boolean).join(", ")}  ${device.udid}`),
            ),
        ),
        shown: ["devices"],
    }),
}

// Keys of sizes in bytes, which show in KB and MB too.
const BYTE_KEYS = new Set(["size", "gzip", "bytes"])
// The most a list of values takes on the line of its key, joined by commas.
const INLINE_LIST = 72

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value)
const keysOf = (object) => Object.keys(object).filter((key) => object[key] !== undefined)

// Whether a value goes on the line of its key: a value without lines of its own, an empty list or
// object, or a short list of values.
function inline(value) {
    if (typeof value === "string") return !value.includes("\n")
    if (Array.isArray(value)) {
        return value.length === 0 || (value.every((item) => item === null || typeof item !== "object") && value.join(", ").length <= INLINE_LIST)
    }
    if (isObject(value)) return keysOf(value).length === 0
    return true
}

// A value on a line: null and the empty ones in grey, a size with its KB or MB.
function valuePieces(value, key) {
    if (value === null) return [muted("null")]
    if (value === "") return [muted('""')]
    if (Array.isArray(value)) return value.length === 0 ? [muted("[]")] : [plain(value.map(String).join(", "))]
    if (isObject(value)) return [muted("{}")]
    if (typeof value === "number" && BYTE_KEYS.has(key)) return [plain(String(value)), muted(`  ${formatBytes(value)}`)]
    return [plain(String(value))]
}

// A field of an object: its key, in grey, in a column as wide as the widest of the object, and its
// value after it, or under it, one step in, when it has lines of its own. first is what goes before
// the first line, like "- " for the first field of an item of a list, and rest before the others.
function fieldLines(key, value, width, first, rest) {
    if (inline(value)) return [line("out", first, muted(key.padEnd(width)), "  ", ...valuePieces(value, key))]
    return [line("out", first, muted(key)), ...blockLines(value, `${rest}  `)]
}

// The lines of a value that has lines of its own, each after indent: a text, by its lines, a list,
// an item a line, after "- ", and an object, a field a line (see fieldLines).
function blockLines(value, indent) {
    if (typeof value === "string") return value.split("\n").map((text) => line("out", indent, plain(text)))
    if (Array.isArray(value)) return value.flatMap((item) => itemLines(item, indent))
    if (isObject(value)) return objectLines(value, indent, indent)
    return [line("out", indent, ...valuePieces(value))]
}

function objectLines(object, first, rest) {
    const keys = keysOf(object)
    const width = Math.max(0, ...keys.map((key) => key.length))
    return keys.flatMap((key, index) => fieldLines(key, object[key], width, index === 0 ? first : rest, rest))
}

function itemLines(item, indent) {
    const rest = `${indent}  `
    if (isObject(item) && keysOf(item).length > 0) return objectLines(item, `${indent}- `, rest)
    if (inline(item)) return [line("out", `${indent}- `, ...valuePieces(item))]
    return [line("out", `${indent}-`), ...blockLines(item, rest)]
}

// The whole of a value, like the data of a result, as lines, each after indent: the log of the TUI
// says everything a command gives, for people as much as for an agent.
export function valueLines(value, indent = "") {
    if (value === null || value === undefined) return []
    return inline(value) && !isObject(value) ? [line("out", indent, ...valuePieces(value))] : blockLines(value, indent)
}

// The fields of an event but those of skip, which its lines say already, each after indent.
function restLines(event, skip, indent) {
    const rest = Object.fromEntries(Object.entries(event).filter(([key, value]) => !skip.includes(key) && value !== undefined))
    return keysOf(rest).length ? objectLines(rest, indent, indent) : []
}

// Words joined by separator, in lines of width at most: text cut between words, or the options
// of a flag between them.
function wrap(text, width, words = String(text).split(/\s+/).filter(Boolean), separator = " ") {
    const lines = []
    let current = ""
    for (const word of words) {
        if (current && current.length + separator.length + word.length > width) {
            lines.push(current)
            current = word
        } else current = current ? `${current}${separator}${word}` : word
    }
    return current ? [...lines, current] : [""]
}

const sentence = (text) => (/[.!?:)]$/.test(text) ? text : `${text}.`)
// The first sentence of a description, for the list of commands.
const firstSentence = (text) => (text ? (String(text).match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text) : "")
const helpValue = (value) => (typeof value === "string" && (value === "" || /\s/.test(value)) ? JSON.stringify(value) : String(value))

// The usage of a command, which --help gives, in sections with their title in bold: the first
// sentence of its description, how to run it with every flag, its flags, each with what it is
// (required, …), its default and its options, and its whole description. uno alone lists the
// commands instead.
function usageLines(data) {
    if (Array.isArray(data.commands)) return commandsLines(data)
    const title = (text) => line("out", { text, bold: true })
    const args = data.args ?? []
    const choices = (arg) => (Array.isArray(arg.options) && arg.type !== "boolean" ? arg.options.map((option) => String(option.value)).join("|") : null)
    // How each flag is written: --flag alone for a boolean, --flag=<option> with options, and else
    // --flag=<value>; in the usage, each with its options, and in brackets unless it is required.
    const shorts = args.some((arg) => arg.short)
    const flagText = (arg) =>
        `${arg.short ? `${arg.short}, ` : shorts ? "    " : ""}${arg.flag}${arg.type === "boolean" ? "" : choices(arg) ? "=<option>" : "=<value>"}`
    const usageText = (arg) => {
        const text = `${arg.short ?? arg.flag}${arg.type === "boolean" ? "" : ` ${choices(arg) ?? "<value>"}`}`
        return arg.required ? text : `[${text}]`
    }
    const width = Math.max(...args.map((arg) => flagText(arg).length)) + 2
    const describe = 100 - width - 2
    const flagLines = args.flatMap((arg) => {
        const tags = [arg.required && "required", arg.positional && "positional", arg.conditional && "conditional"].filter(Boolean)
        const text = `${sentence(arg.description ?? "")}${tags.length ? ` [${tags.join(", ")}]` : ""}`
        const notes = [
            ...(arg.default !== undefined ? [`<default: ${helpValue(arg.default)}>`] : []),
            ...(choices(arg) ? [`<options: ${choices(arg)}>`] : []),
        ]
        return [
            ...wrap(text, describe).map((part, i) => line("out", "  ", i === 0 ? { text: flagText(arg).padEnd(width), bold: true } : " ".repeat(width), part)),
            ...notes.flatMap((note) => wrap(null, describe, note.split("|"), "|").map((part) => line("out", "  ", " ".repeat(width), muted(part)))),
        ]
    })
    const usage = wrap(null, 96, [`$ ${data.command}`, ...args.map(usageText)]).map((part, i) => line("out", i ? "    " : "  ", part))
    const sections = [
        ["USAGE", usage],
        args.length && ["FLAGS", flagLines],
        data.description && ["DESCRIPTION", wrap(data.description, 98).map((part) => line("out", `  ${part}`))],
    ].filter(Boolean)
    return [
        ...(data.description ? [line("out", firstSentence(data.description)), line("out", "")] : []),
        ...sections.flatMap(([name, rows], i) => [...(i ? [line("out", "")] : []), title(name), ...rows]),
    ]
}

// The help of uno alone, in sections with their title in bold: its version, how to run it, its
// commands with the first sentence of each, and its flags.
function commandsLines(data) {
    const title = (text) => line("out", { text, bold: true })
    const entries = data.commands.map((entry) =>
        typeof entry === "string"
            ? { name: entry.replace(/^uno /, ""), description: "" }
            : { name: entry.command.replace(/^uno /, ""), description: firstSentence(entry.description) },
    )
    const options = (data.args ?? []).map((arg) => ({
        name: `${arg.short ? `${arg.short}, ` : ""}${arg.flag}`,
        description: sentence(arg.description ?? ""),
    }))
    const width = Math.max(...[...entries, ...options].map((entry) => entry.name.length)) + 2
    const table = (rows) =>
        rows.flatMap((row) =>
            wrap(row.description, 100 - width - 2).map((part, i) =>
                line("out", "  ", i === 0 ? row.name.padEnd(width) : " ".repeat(width), part),
            ),
        )
    const sections = [
        data.version && ["VERSION", [line("out", `  ${data.version}`)]],
        ["USAGE", [line("out", "  $ uno [COMMAND]")]],
        data.description && ["DESCRIPTION", wrap(data.description, 98).map((part) => line("out", `  ${part}`))],
        ["COMMANDS", table(entries)],
        options.length && ["OPTIONS", table(options)],
    ].filter(Boolean)
    return sections.flatMap(([name, rows], i) => [...(i ? [line("out", "")] : []), title(name), ...rows])
}

const isUsage = (data) => isObject(data) && typeof data.command === "string" && /^uno\b/.test(data.command) && Array.isArray(data.args)

// The result of a command as lines: those that say what it made, for the commands it knows (see
// RESULTS), and under them the whole of its data, but the fields they say all of; by its arguments,
// with its paths from cwd, the folder it ran in. A result of another shape than the lines know,
// from another version of uno, is the whole of its data alone.
export function resultLines(args, data, cwd) {
    if (data === null || data === undefined) return []
    if (isUsage(data)) return usageLines(data)
    let said = { lines: [], shown: [] }
    try {
        if (RESULTS[args[0]]) said = { shown: [], ...RESULTS[args[0]](data, cwd, args) }
    } catch {
        said = { lines: [], shown: [] }
    }
    let rest = isObject(data) ? Object.fromEntries(Object.entries(data).filter(([key]) => !said.shown.includes(key))) : data
    if (isObject(rest) && keysOf(rest).length === 0) return said.lines
    // A list alone, like the credentials of a list, under the lines that say how many it has.
    if (said.lines.length && isObject(rest) && keysOf(rest).length === 1 && Array.isArray(rest[keysOf(rest)[0]])) {
        rest = rest[keysOf(rest)[0]]
        if (rest.length === 0) return said.lines
    }
    return [...said.lines, ...valueLines(rest, said.lines.length ? "  " : "")]
}

// The lines of any event but a step, whose line the runner keeps to change it, and a result,
// which resultLines takes.
export function eventLines(event, cwd) {
    switch (event.type) {
        case "exec":
            return [execLine(event, cwd)]
        case "artifact":
            return artifactLines(event, cwd)
        case "log":
            return logLines(event)
        // With the tool that printed it before it, in grey.
        case "output":
            return [line("out", event.source ? muted(`${event.source} `) : null, plain(event.text ?? ""))]
        case "info":
            return [line("note", event.text ?? ""), ...restLines(event, ["type", "text", "parent"], "  ")]
        case "warn":
            return [
                line("warn", `! ${event.text}`),
                ...(event.hint ? [line("note", hintPieces(event.hint))] : []),
                ...restLines(event, ["type", "text", "hint", "parent"], "  "),
            ]
        case "url":
            return [
                line(
                    "out",
                    { text: event.url, href: event.url },
                    event.secure === false ? muted("   (network, without WebGPU: not a secure context)") : null,
                ),
            ]
        case "error":
            return errorLines(event)
        default:
            return [line("out", muted(JSON.stringify(event)))]
    }
}
