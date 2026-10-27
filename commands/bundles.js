// Bundles the app for web and native with the options in uno.config.json.
//
// Usage: uno bundles
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ansi, colorize, fail } from "./bundle/shared.mjs";
import { loadUnoConfig, resolveBundleArgs } from "./bundle/config.mjs";

const cwd = process.cwd();
const bundleScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "bundle.js");
const PLATFORMS = ["web", "native"];

function main() {
  if (process.argv.length > 2) {
    fail("Usage: uno bundles");
  }

  const uno_config = loadUnoConfig(cwd);

  // Both are validated before the first bundle runs.
  const platform_args = PLATFORMS.map((target_platform) => resolveBundleArgs(uno_config, target_platform));

  for (const [index, bundle_args] of platform_args.entries()) {
    console.log(`${index > 0 ? "\n" : ""}${colorize(`$ uno bundle ${bundle_args.join(" ")}`, ansi.dim)}`);
    const result = spawnSync(process.execPath, [bundleScript, ...bundle_args], { stdio: "inherit" });
    if (result.status !== 0) {
      process.exit(result.status ?? 1);
    }
  }
}

main();
