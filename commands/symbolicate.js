// Maps the bundle positions in a stack trace or log back to the sources with the bundle's source map.
//
// Usage: uno symbolicate [<file>] [--sourcemap <file>]
//
// Without <file> it reads standard input (`pbpaste | uno symbolicate`, `adb logcat | uno symbolicate`).
// Without --sourcemap it uses the map of the native bundle in uno.config.json.
import path from "node:path";
import process from "node:process";
import { createReadStream, existsSync } from "node:fs";
import { fail } from "./bundle/shared.mjs";
import { loadUnoConfig } from "./bundle/config.mjs";
import { createStackTranslator, pipeLines } from "./bundle/console.mjs";

const cwd = process.cwd();
const USAGE = "Usage: uno symbolicate [<file>] [--sourcemap <file>]";

function parseArgs() {
  const args = process.argv.slice(2);
  let input_path;
  let map_path;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--sourcemap") {
      map_path = args[++index];
      if (map_path === undefined) {
        fail(USAGE);
      }
    } else if (arg.startsWith("--") || input_path !== undefined) {
      fail(USAGE);
    } else {
      input_path = arg;
    }
  }

  return { input_path, map_path };
}

function nativeMapPath() {
  const uno_config = loadUnoConfig(cwd);
  const output = uno_config.bundles?.native?.output;
  if (typeof output !== "string" || output.length === 0) {
    fail("`uno.config.json` must define `bundles.native.output`, or pass `--sourcemap <file>`.");
  }

  return path.join(uno_config.dist, `${output}.map`);
}

function main() {
  const { input_path, map_path = nativeMapPath() } = parseArgs();
  if (input_path !== undefined && !existsSync(input_path)) {
    fail(`File not found: ${input_path}`);
  }

  let translate;
  try {
    translate = createStackTranslator(cwd, path.resolve(cwd, map_path));
  } catch (error) {
    fail(error.message);
  }

  const input = input_path === undefined ? process.stdin : createReadStream(input_path);
  pipeLines(input, process.stdout, translate);
}

main();
