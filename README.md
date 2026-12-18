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

The TUI checks npm for a newer CLI version when it opens. Select **Update** to update the global npm installation and reopen the current project, or **×** to dismiss the notice for this session. Update is available once all running commands have finished.

Run `uno --help` to list the commands and use the CLI directly, without the TUI.

## Agent Skill

```bash command
npx skills add uno-build/cli --skill uno-cli
```

## License

The Uno CLI is licensed under the [Apache License 2.0](./LICENSE).

You can choose a license for your own code in projects created with `uno create`. Keep the applicable licenses and notices for any template code, dependencies, and third-party assets you redistribute.
