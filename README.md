<img src="./assets/banner.jpg" alt="uno/cli" width="100%" />

## Requirements

- **[Node.js](https://nodejs.org/en/download)** 22 or newer (`node >= 22`)
- **iOS builds (macOS only)**: [Xcode](https://apps.apple.com/app/xcode/id497799835) and [Xcode Command Line Tools](https://developer.apple.com/xcode/resources/)
- **Android builds**: [Android SDK](https://developer.android.com/studio), [platform tools](https://developer.android.com/tools/releases/platform-tools) (`adb`), and a [JDK](https://adoptium.net/) 17 or newer

## Installation

Install the CLI globally:

```bash command
npm install -g @uno.build/cli
```

Run `uno` with no command to open its interactive TUI in the current folder:

```bash command
uno
```

Or run `uno --help` to list its commands and use the CLI directly, without the TUI.

## Agent Skill

```bash command
npx skills add uno-build/cli --skill uno-cli
```
