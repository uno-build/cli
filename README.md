<img src="./assets/banner.jpg" alt="uno/cli" width="100%" />

## Requirements

- **[Node.js](https://nodejs.org/en/download)** 22 or newer (`node >= 22`)
- **iOS and macOS builds (Mac only)**: [Xcode](https://apps.apple.com/app/xcode/id497799835) and [Xcode Command Line Tools](https://developer.apple.com/xcode/resources/)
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

On Windows, Uno uses ASCII for the menu, status marks and spinner unless it detects Windows Terminal, VS Code or an xterm-compatible terminal. Other platforms default to Unicode. If symbols are missing, run `set UNO_ASCII=1` in Command Prompt before starting Uno. Use `set UNO_ASCII=0` to force Unicode or `set UNO_ASCII=` to restore automatic detection.

The TUI checks npm for a newer CLI version when it opens. Select **Update** to update the global npm installation and reopen the current project, or **x** to dismiss the notice for this session. Update is available once all running commands have finished.

Run `uno --help` to list the commands and use the CLI directly, without the TUI.

## macOS

Run `uno run macos` on macOS 14 or later to build for this Mac and stream the app console.
Use `uno build macos` to create a universal app for Apple silicon and Intel. Choose the distribution
in **Build → macOS** or pass it on the command line.

- **Local** (default) creates a standalone `.app` with ad hoc signing for testing on this Mac. Use `uno run --build <id>` to open it again.
- **Developer ID** creates a signed DMG with an Applications shortcut for direct download. Pass `--developer-id <identity>`. An optional
  `--notary-profile <name>` submits it to Apple with a saved `notarytool` profile and staples the ticket.
- **Mac App Store** (`uno build macos app-store`) creates a sandboxed app and a signed `.pkg`.
  Set a final app ID. The build dialog reuses Apple Distribution and Mac Installer Distribution
  identities from Uno or Keychain. Select the team key to create missing certificates with Apple.
  From the CLI, run `uno credentials macos certificate ensure` first. Use `--team <id>` if several
  teams qualify for the build. Upload the package separately.

`uno builds macos` lists the builds, their artifacts and debug symbols.

## Agent Skill

```bash command
npx skills add uno-build/cli --skill uno-cli
```

## License

The Uno CLI is licensed under the [Apache License 2.0](./LICENSE).

You can choose a license for your own code in projects created with `uno create`. Keep the applicable licenses and notices for any template code, dependencies, and third-party assets you redistribute.
