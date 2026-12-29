---
name: uno-cli
description: Create, run, bundle, build, sign, and publish uno apps for Web, iOS, macOS, and Android with the uno CLI (@uno.build/cli). Use when running uno commands, configuring uno.config.json, managing iOS/Android signing credentials, symbolicating stack traces, or parsing uno NDJSON output in scripts and CI.
---

# uno CLI

`uno` (`@uno.build/cli`) is the command-line tool for creating, running, bundling, building, signing, and submitting uno projects for Web, iOS, macOS, and Android.

## Rules for agents and scripts

- Every command is non-interactive and emits **NDJSON** (one JSON object per line) to `stdout` whenever `stdout` is not a terminal (pipes, scripts, CI, agents). In a terminal, `uno` prints the same events as colored text for people instead. Set `UNO_OUTPUT=ndjson` to force NDJSON, or `UNO_OUTPUT=human` to force text. Commands never prompt for input.
- The final event is always `{"type":"result","data":...}` (exit code `0`) or `{"type":"error","code":...,"message":...}` (exit code `1` for runtime failures, `2` for usage/argument errors).
- Run `uno <command> --help` to inspect the exact flags, defaults, and allowed options of any command as structured JSON.
- Positional arguments are supported for common options (for example, `uno run ios` or `uno build android release aab`).
- Credentials are stored in `~/.uno/credentials` and managed with `uno credentials`; see [~/.uno](uno-home.mdx) for everything uno keeps there.
- Project settings live in `uno.config.json` at the project root, which almost every command reads: see [uno.config.json](config.mdx).

## Commands

- `uno`: open the interactive TUI in the current folder (needs a terminal; without one it prints the help).
- `uno doctor`: verify the build tools for iOS, macOS and Android.
- `uno create`: scaffold a new project (`--title`, `--engine`, `--ui`, `--app-id`, `--dir`).
- `uno devices`: list iOS simulators, Android emulators, and connected devices.
- `uno run`: build, install, launch, and stream console logs (`--platform`, `--device`, `--timeout`, `--exit-on-error`).
- `uno bundle`: bundle JS/TS and WGSL shaders for `web`, `native`, or `all`.
- `uno build`: produce distributable Web, iOS (`.ipa` / `.app`), macOS (`.app` / `.zip` / `.pkg`), or Android (`.apk` / `.aab`) builds.
- `uno builds`: list or delete builds produced by `uno build`.
- `uno credentials`: manage keystores, Google service account keys, Apple certificates, provisioning profiles, and App Store Connect API keys.
- `uno submit`: upload builds to App Store Connect (TestFlight) or Google Play, or list store builds.
- `uno symbolicate`: map bundle stack trace positions back to original sources using source maps.
- `uno app-id`: read or update the iOS bundle ID and Android application ID (`--set`, `--team`).

## References

- [Project structure](project-structure.mdx)
- [`uno.config.json`](config.mdx)
- [`uno`](commands/uno.mdx)
- [`uno create`](commands/create.mdx)
- [`uno run`](commands/run.mdx)
- [`uno bundle`](commands/bundle.mdx)
- [`uno build`](commands/build.mdx)
- [`uno submit`](commands/submit.mdx)
- [`uno credentials`](commands/credentials.mdx)
- [`uno builds`](commands/builds.mdx)
- [`uno devices`](commands/devices.mdx)
- [`uno doctor`](commands/doctor.mdx)
- [`uno symbolicate`](commands/symbolicate.mdx)
- [`uno app-id`](commands/app-id.mdx)
- [`~/.uno`](uno-home.mdx)
- [NDJSON Output](ndjson-output.mdx)
