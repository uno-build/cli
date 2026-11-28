// The events of the commands of uno (see lib/output.js) as the lines of a log, for people: each
// line is { pieces, kind }, its pieces being { text, fg, bold } in the colours of the design
// system, and kind the colour of the pieces without one (see LogView). The commands print no
// colours: the look is all here.
import path from "node:path"
import { theme } from "./theme.js"

const muted = (text) => ({ text, fg: theme.text.tertiary })
const plain = (text) => ({ text })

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
    const relative = path.relative(cwd, file)
    return relative && !relative.startsWith("..") ? relative : file
}

// A time in milliseconds since the epoch as hh:mm:ss.mmm of the local time.
export function timeText(time) {
    const date = new Date(time)
    const pad = (value, length = 2) => String(value).padStart(length, "0")
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

export function formatBytes(size) {
    if (size < 1024) return `${size} B`
    const units = ["KB", "MB", "GB"]
    let value = size / 1024
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit += 1
    }
    return `${value.toFixed(1)} ${units[unit]}`
}

// A time in milliseconds as a log says how long something took: 38 ms, 4.2 s, 2 min 5 s.
export function durationText(ms) {
    if (ms < 1000) return `${Math.round(ms)} ms`
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
    const seconds = Math.round(ms / 1000)
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

// A step, as it starts and as it ends: one line, which the runner changes in place. Once it ends,
// like the tool calls of pine: the mark in the colour of how it went, the title in bold, and how
// long it took, ms, in grey, when the runner timed it.
export function stepLine({ title, status, ms }) {
    const took = ms === undefined ? null : muted(`  ${durationText(ms)}`)
    if (status === "done") return line("success", "✔ ", { text: title, fg: theme.text.primary, bold: true }, took)
    if (status === "fail") return line("error", "✖ ", { text: title, bold: true }, took)
    return line("note", `… ${title}`)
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

function errorLines(event) {
    const lines = [line("error", { text: `✖ ${event.message}`, bold: true })]
    // The first error is in the message already.
    for (const error of (event.errors ?? []).slice(1)) lines.push(line("error", `  ${whereText(error)}${error.text}`))
    if (event.log) lines.push(...logLines(event.log).slice(1))
    for (const text of String(event.output ?? "").split("\n").filter(Boolean)) lines.push(line("out", muted(`  ${text}`)))
    for (const check of (event.checks ?? []).filter((check) => !check.passed)) lines.push(line("error", `  ✖ ${check.label}`))
    // The message of an invalid one lists them already.
    if (event.options?.length && !/\(options: /.test(event.message)) {
        lines.push(line("note", `  Options: ${event.options.map((option) => option.label ? `${option.value} (${option.label})` : option.value).join(", ")}`))
    }
    if (event.hint) lines.push(line("note", `  ${event.hint}`))
    return lines
}

// What a command made, in its result, as lines; by the command, the first word of its arguments,
// with its paths from cwd, the folder it ran in. A result it does not know is left out: the runner
// says the command exited.
const RESULTS = {
    create: (data, cwd) => [line("success", `✔ Created ${data.title} in ${shortPath(cwd, data.dir)}`)],
    // Each bundle, and its files with their sizes, which line up in a column.
    bundle: (data, cwd) => {
        const rows = data.bundles.map((bundle) =>
            [...(bundle.files ?? []), ...(bundle.bytecodeFiles ?? [])].map((file) => ({ ...file, name: shortPath(cwd, file.file) })),
        )
        const width = Math.max(0, ...rows.flat().map((file) => file.name.length)) + 2
        return data.bundles.flatMap((bundle, index) => [
            line("out", { text: bundle.platform, bold: true }, muted(`  ${shortPath(cwd, bundle.entry)}`)),
            ...rows[index].map((file) =>
                line("out", muted(`  ${file.name.padEnd(width)}${formatBytes(file.size).padStart(8)}${file.gzip ? `  ${formatBytes(file.gzip)} gzip` : ""}`)),
            ),
        ])
    },
    build: (data, cwd) => [
        line("success", `✔ Built ${shortPath(cwd, data.ipa ?? data.app ?? data.aab ?? data.apk ?? data.dir)}`),
        ...(data.profile ? [line("note", `  Signed with ${data.profile.name} (${data.profile.type})`)] : []),
        ...(data.keystore ? [line("note", `  Signed with ${data.keystore}`)] : []),
    ],
    // Where the build went, and whether Apple has processed it, with --wait, or still is; or, with
    // --action list, how many builds the store has of the app.
    submit: (data, cwd) =>
        data.builds
            ? [line("success", `✔ ${data.builds.length} build${data.builds.length === 1 ? "" : "s"} of ${data.app.name} in App Store Connect`)]
            : [
                  line("success", `✔ Uploaded ${shortPath(cwd, data.ipa)}`, muted(`  ${data.bundleId} ${data.version} (${data.buildNumber})`)),
                  line(
                      "note",
                      data.state
                          ? "  Apple has processed it: it is in TestFlight."
                          : `  Apple is processing it, which takes up to half an hour · delivery ${data.deliveryId ?? "unknown"}`,
                  ),
              ],
    run: (data) => {
        const how = { closed: "The app closed", stopped: "Stopped", timeout: "Timed out", error: "Stopped on an error" }
        const counts = data.logs === undefined ? "" : ` · ${data.logs} logs, ${data.errors} errors`
        return [line("note", `${how[data.ended] ?? data.ended}${counts}`)]
    },
    doctor: (data) => data.checks.map((check) => line(check.passed ? "success" : "error", `${check.passed ? "✔" : "✖"} ${check.platform}: ${check.label}`)),
    devices: (data) =>
        data.devices.map((device) =>
            line(
                "out",
                plain(device.name),
                muted(`  ${[device.platform, device.kind, device.os, device.booted && "booted"].filter(Boolean).join(", ")}  ${device.udid}`),
            ),
        ),
}

export function resultLines(command, data, cwd) {
    if (!data || !RESULTS[command]) return []
    try {
        return RESULTS[command](data, cwd)
    } catch {
        // A result of another shape than this TUI knows, from another version of uno.
        return []
    }
}

// The lines of any event but a step, whose line the runner keeps to change it, and a result,
// which resultLines takes.
export function eventLines(event) {
    switch (event.type) {
        case "log":
            return logLines(event)
        case "output":
            return [line("out", event.text ?? "")]
        case "info":
            return [line("note", event.text ?? "")]
        case "warn":
            return [line("warn", `! ${event.text}`), ...(event.hint ? [line("note", `  ${event.hint}`)] : [])]
        case "url":
            return [
                line(
                    "out",
                    { text: event.url, fg: theme.highlight },
                    event.secure === false ? muted("   (network, without WebGPU: not a secure context)") : null,
                ),
            ]
        case "error":
            return errorLines(event)
        default:
            return [line("out", muted(JSON.stringify(event)))]
    }
}
