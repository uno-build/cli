#!/bin/sh
# Runs a build phase of uno for App.xcodeproj: prepare or resources (see commands/build/ios/
# xcode.mjs in the uno CLI). Xcode does not run its phases with the PATH of the terminal,
# so node and uno are found where uno saved them, in .xcode.env.local, which each uno command
# writes for this Mac; or else in the PATH of the login shell.
set -e

if [ -f "$SRCROOT/.xcode.env.local" ]; then
    . "$SRCROOT/.xcode.env.local"
fi
if [ -z "$NODE_BINARY" ] || [ -z "$UNO_CLI_ROOT" ]; then
    PATH="$("${SHELL:-/bin/zsh}" -lc 'printf %s "$PATH"')"
    NODE_BINARY="${NODE_BINARY:-$(command -v node || true)}"
    if [ -z "$UNO_CLI_ROOT" ] && UNO_BIN="$(command -v uno)"; then
        UNO_CLI_ROOT="$(cd "$(dirname "$(realpath "$UNO_BIN")")/.." && pwd)"
    fi
fi
if [ -z "$NODE_BINARY" ] || [ -z "$UNO_CLI_ROOT" ]; then
    echo "error: node or uno not found. Run uno build ios in the project once, which saves where they are in platforms/ios/.xcode.env.local." >&2
    exit 1
fi

exec "$NODE_BINARY" "$UNO_CLI_ROOT/commands/build/ios/xcode.mjs" "$1"
