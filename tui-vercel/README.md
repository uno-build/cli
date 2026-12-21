# Uno with Vercel TUI

This prototype runs alongside the Ink interface. It uses Node.js 24 or newer and shares Uno's palette, projects, command runner, session history, clipboard and update checks. The published CLI and `npm run tui` still use Ink and keep their existing Node.js requirements.

## Try it

From the CLI repository root, install both sets of dependencies once.

```sh
npm install
npm install --prefix tui-vercel
npm run tui:vercel
```

By default, the interface opens the folder where you invoked npm. A folder with `uno.config.json` opens Run. Elsewhere, the welcome screen lets you open a recent project or create one with `uno create`. Both interfaces share the recent projects in `~/.uno/projects.json`. Removing a recent entry leaves the project files in place.

Pass a directory to open a particular project, or use the demo to try the controls with simulated devices and 5,000 log lines.

```sh
npm run tui:vercel -- ./my-game
npm run tui:vercel -- --demo
```

## Current scope

- **Run** starts real commands. Web starts the local server and opens the browser. iOS and Android each scan for compatible simulators, emulators and connected devices. Choosing an active target in **+ Run** restarts it. Its existing log stays visible. The session panel lets you inspect and stop individual commands.
- **Physical iOS devices** require an Xcode team. If the project still has a provisional app ID, Run asks for the final ID before signing. Submitting it runs `uno app-id --set` in the project, updating the native projects and registering the ID with Apple when a matching team key is available. If validation or registration fails, correct the ID in the same dialog.
- **Build history** offers Run for existing websites, simulator apps, installable IPAs and APKs. This uses `uno run --build` with the saved artifact and skips signing. Store-only packages and missing files have no Run button.
- **Submit** shows eligible local builds. The account menu shows the credential sections and Cloud. Use `npm run tui -- ./my-game` to create builds, upload them or manage credentials.
- **Demo** simulates command output in memory and skips project registration, device discovery and update checks.

## Controls

| Key or gesture | Action |
| --- | --- |
| Tab / Shift+Tab | Move focus forward or backward |
| ← / → | Switch tabs while the tab bar has focus |
| ↑ / ↓, Enter or click | Navigate and choose a list item |
| Delete / Backspace | Remove the selected recent project |
| Tab in a blank text field | Edit the suggested value |
| R | Open Run, or stop or restart the selected target |
| D | Scan a real project for devices |
| L or the bottom bar | Toggle the session panel |
| Wheel, arrows, Page Up / Page Down or scrollbar drag | Scroll through log output |
| End with the log focused | Follow the latest output |
| Drag, then press C or click the selection | Copy log text, table cells or project paths |
| Esc | Clear a selection, go back or close the current panel |
| Q outside dialogs or Ctrl+C | Quit and stop active runs |

The minimum terminal size is 60 columns by 13 rows, or 16 rows while the update banner is visible. The log preserves the original line breaks on copy and supports terminal hyperlinks.

## Checks

```sh
npm --prefix tui-vercel run typecheck
npm --prefix tui-vercel test
```

The tests use `createTestApp`, temporary project files and simulated commands for device discovery, signing and installation. They run without a terminal, mobile SDKs, Apple accounts or a browser.
