// Bundles the app for web and native with the options in uno.config.json.
//
// Usage: uno bundles
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ansi, colorize, fail, loadJsonConfig } from "./bundle/shared.mjs";

const cwd = process.cwd();
const configPath = path.join(cwd, "uno.config.json");
const bundleScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "bundle.js");
const PLATFORMS = ["web", "native"];
const BUNDLE_FORMATS = new Set(["cjs", "esm"]);
const BUNDLE_COMPONENTS = new Set(["solid", "react", "vue"]);

function resolveBundleArgs(uno_config, target_platform) {
  const bundle_config = uno_config.bundles?.[target_platform];
  if (!bundle_config || typeof bundle_config !== "object" || Array.isArray(bundle_config)) {
    fail(`\`uno.config.json\` must define a \`bundles.${target_platform}\` object.`);
  }

  const output = bundle_config.output;
  if (typeof output !== "string" || output.length === 0) {
    fail(`\`uno.config.json\` must define a non-empty string \`bundles.${target_platform}.output\`.`);
  }

  const { format = "esm" } = bundle_config;
  if (!BUNDLE_FORMATS.has(format)) {
    fail(`\`bundles.${target_platform}.format\` must be "cjs" or "esm" when specified in \`uno.config.json\`.`);
  }

  const minify = bundle_config.minify;
  if (typeof minify !== "boolean") {
    fail(`\`uno.config.json\` must define a boolean \`bundles.${target_platform}.minify\`.`);
  }

  return [
    "--platform", target_platform,
    "--entry", uno_config.entry,
    "--output", path.join(uno_config.dist, output),
    "--format", format,
    "--minify", String(minify),
    "--components", uno_config.components ?? "none",
  ];
}

function main() {
  if (process.argv.length > 2) {
    fail("Usage: uno bundles");
  }

  const uno_config = loadJsonConfig(cwd, configPath, "uno.config.json");

  if (typeof uno_config.entry !== "string" || uno_config.entry.length === 0) {
    fail('`uno.config.json` must define a non-empty string `entry`.');
  }
  if (uno_config.components !== undefined && !BUNDLE_COMPONENTS.has(uno_config.components)) {
    fail('`uno.config.json` must define `components` as "solid", "react" or "vue".');
  }
  if (typeof uno_config.dist !== "string" || uno_config.dist.length === 0) {
    fail('`uno.config.json` must define a non-empty string `dist`.');
  }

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
