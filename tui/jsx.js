// Lets Node import .jsx files directly: node --import ./tui/jsx.js tui/main.jsx
// It registers a load hook that compiles each .jsx file with esbuild before Node runs it.
import { register } from "node:module"
import { isMainThread } from "node:worker_threads"
import { fileURLToPath } from "node:url"
import { transform } from "esbuild"

// This file is imported twice: once with --import (main thread), where it registers itself,
// and once more inside the thread of the hooks, where Node only needs the load export.
if (isMainThread) register(import.meta.url)

export async function load(url, context, nextLoad) {
    if (!url.endsWith(".jsx")) return nextLoad(url, context)

    const { source } = await nextLoad(url, { ...context, format: "module" })
    const { code } = await transform(String(source), {
        loader: "jsx",
        jsx: "automatic",
        format: "esm",
        sourcemap: "inline",
        sourcefile: fileURLToPath(url),
    })
    return { format: "module", source: code, shortCircuit: true }
}
