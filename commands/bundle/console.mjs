// Runs the command that shows a native app's console (`uno run ios`, macos, android…). When the native bundle is
// minified, stack positions in its output are mapped back to the sources with the bundle's source map.
import path from "node:path";
import process from "node:process";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { ansi, colorize } from "./shared.mjs";

export function runNativeConsole(cwd, uno_config, command, args) {
  const native_bundle = uno_config.bundles.native;
  if (!native_bundle.minify) {
    const result = spawnSync(command, args, { cwd, stdio: "inherit" });
    process.exit(result.status ?? 0);
  }

  let translate;
  try {
    translate = createStackTranslator(cwd, path.join(cwd, uno_config.dist, `${native_bundle.output}.map`));
  } catch (error) {
    console.error(colorize(`${error.message}; showing minified positions.`, ansi.dim));
    translate = (line) => line;
  }
  const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  pipeLines(child.stdout, process.stdout, translate);
  pipeLines(child.stderr, process.stderr, translate);
  // Ctrl+C also reaches the child, which closes the app; wait for it to exit instead of dying first.
  process.on("SIGINT", () => {});
  child.on("close", (status) => process.exit(status ?? 0));
}

// Rewrites `<bundle>:<line>:<column>` with the original position from the bundle's source map. The bundle is the
// map's file without `.map`, matched with any directory in front, since device logs show it under the app's path.
// Throws when the source map can't be read.
export function createStackTranslator(cwd, map_path) {
  let source_map;
  try {
    source_map = new SourceMap(JSON.parse(readFileSync(map_path, "utf8")));
  } catch (error) {
    throw new Error(`Source map not available (${error.message})`);
  }

  const map_dir = path.dirname(map_path);
  const bundle_name = path.basename(map_path).replace(/\.map$/, "");
  const escaped_name = bundle_name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const position = new RegExp(`(?:[^\\s()]*/)?${escaped_name}:(\\d+):(\\d+)`, "g");

  return (line) => line.replace(position, (match, line_number, column) => {
    const entry = source_map.findEntry(Number(line_number) - 1, Number(column) - 1);
    if (!entry?.originalSource) {
      return match;
    }

    const source = path.relative(cwd, path.resolve(map_dir, entry.originalSource));
    return `${source}:${entry.originalLine + 1}:${entry.originalColumn + 1}`;
  });
}

export function pipeLines(input, output, transform) {
  let pending = "";
  input.setEncoding("utf8");
  input.on("data", (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      output.write(`${transform(line)}\n`);
    }
  });
  input.on("end", () => {
    if (pending) {
      output.write(transform(pending));
    }
  });
}
