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

- **Run** starts real commands. Choosing Web starts the local server and opens the browser. Choosing iOS or Android runs `uno devices` and lists iOS simulators, Android emulators or connected Android devices. The session panel lets you inspect individual commands and stop a running one.
- **Build and Submit** show local build history and eligible store artifacts. The account menu shows the credential sections and Cloud. Use `npm run tui -- ./my-game` for builds, uploads, credentials and physical iOS signing.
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

The tests use `createTestApp`, temporary project files and simulated device discovery. They run without a terminal, mobile SDKs or a browser.
