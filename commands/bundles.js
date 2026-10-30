// Bundles the app for web and native, or only for the platform given, with the options in uno.config.json.
//
// Usage: uno bundles [web|native]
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
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && !PLATFORMS.includes(args[0]))) {
    fail("Usage: uno bundles [web|native]");
  }

  const uno_config = loadUnoConfig(cwd);

  // All are validated before the first bundle runs.
  const platform_args = (args.length === 1 ? args : PLATFORMS).map((target_platform) => resolveBundleArgs(uno_config, target_platform));

  for (const [index, bundle_args] of platform_args.entries()) {
    console.log(`${index > 0 ? "\n" : ""}${colorize(`$ uno bundle ${bundle_args.join(" ")}`, ansi.dim)}`);
    const result = spawnSync(process.execPath, [bundleScript, ...bundle_args], { stdio: "inherit" });
    if (result.status !== 0) {
      process.exit(result.status ?? 1);
    }
  }
}

main();
