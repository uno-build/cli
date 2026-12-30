# Uno with Vercel TUI

Running `uno` in a terminal opens this interface. Use Node.js 22.12 or newer for the npm package. Earlier Node.js 22 releases fail strict installation because of the CLI’s unplugin dependency. Use Node.js 24 or newer to develop and build the TUI from the CLI repository root.

```sh
npm install
npm run tui
```

`npm pack` and `npm publish` run `npm run build:tui` automatically. The resulting `dist/tui.js` includes Vercel TUI and imports shared JavaScript modules from the CLI.

By default, the interface opens the folder where you invoked npm. A folder with `uno.config.json` opens Run. Elsewhere, the welcome screen lets you open a recent project or create one with `uno create`. Uno stores the recent projects in `~/.uno/projects.json`. Removing a recent entry leaves the project files in place.

Pass a directory to open a particular project, or use the demo to try the controls with simulated devices and 5,000 log lines.

```sh
npm run tui -- ./my-game
npm run tui -- --demo
```

## Current scope

- **Run** starts real commands. Web starts the local server and opens the browser. macOS launches the app on this Mac. iOS and Android each scan for compatible simulators, emulators and connected devices. Choosing an active target in **+ Run** restarts it. Its existing log stays visible. The session panel lets you inspect and stop individual commands.
- **Physical iOS devices** require an Xcode team. If the project still has a provisional app ID, Run asks for the final ID before signing. Submitting it runs `uno app-id --set` in the project, updating the native projects and registering the ID with Apple when a matching team key is available. If validation or registration fails, correct the ID in the same dialog.
- **+ Build** creates a website, a universal Mac app or a signed mobile release. One build can run at a time, independently of Run. Follow its current step in the table, open the session panel for logs or choose **Cancel** to stop it.
- **macOS** offers Local (default), Developer ID and Mac App Store. Local creates a standalone `.app` without a certificate. Developer ID creates a DMG using a certificate in Keychain or an imported .p12. Entering a `notarytool` profile sends the DMG to Apple for notarization.
- **Mac App Store** uses Apple Distribution and Mac Installer Distribution for the same team. Choose a ready team, select **Create** for the missing certificates or import an App Store Connect team key when prompted. Uno reuses the team keys and Apple Distribution certificates saved for iOS. The dialog also asks for a final app ID if needed. Reveal the signed `.pkg` in Build history to upload it separately.
- **Android** builds an AAB by default, or an APK for direct installation. Uno uses the project's saved keystore or offers to create or import one. You can type or drop a file path relative to the project. Passwords are masked and passed through the environment.
- **iOS** offers App Store (default), Ad hoc and App development. Choose an Xcode team or use project credentials. With an App Store Connect key, Uno can create a missing profile and certificate with Apple. Signed iOS builds and Android AABs ask you to set a provisional app ID to its final value before building.
- **Build history** offers Run for saved websites, local and Developer ID Mac apps, simulator apps, installable IPAs and APKs. This uses `uno run --build` with the saved artifact and skips signing. Click a file path to reveal it on the desktop, or drag to copy the full path. **Delete** immediately removes a saved build and its files.
- **Submit** lists App Store IPAs and signed AABs alongside builds and releases reported by the selected store. With a saved key and a final app ID, it checks for duplicate build numbers and closed iOS versions. Click an iOS version to open its page in App Store Connect.
- **Uploading** starts as soon as you choose **Submit** on a row. iOS waits for Apple to process the build for TestFlight. Android releases it to Google Play internal testers. Promote it to production separately in the store console. Each store accepts one upload at a time. **Log** opens that command, and **Cancel** stops the local command. A store may already have received the file.
- **Build Credentials** groups iOS profiles, iOS and macOS certificates and App Store Connect team keys under **Apple**. **Android** contains keystores and Google service account keys. Build and Submit link directly to the section you need. Uno stores the credentials in `~/.uno`.
- **Create and import** work on the project or team shown in the dialog. Creating an Android keystore starts immediately. Creating a certificate or profile uses Apple services. Importing a store key checks it with Apple or Google. For profiles and keystores, the project needs an `id` in `uno.config.json`.
- **Export** writes a copy to a folder you choose. Store the copy and any accompanying password file securely. **Remove** asks for confirmation before deleting Uno's local copy. It does not revoke a key or certificate with the provider.
- **Demo** simulates Run in memory and skips project registration, device discovery and update checks. Build, Submit and credential management are disabled.

## Controls

| Key or gesture | Action |
| --- | --- |
| Tab / Shift+Tab | Move focus forward or backward |
| ← / → | Switch tabs while the tab bar has focus |
| ↑ / ↓, Enter or click | Navigate and choose a list item |
| Delete / Backspace | Remove the selected recent project |
| Tab in a blank text field | Edit the suggested value |
| Ctrl+O or Browse in a file or folder field | Open the system picker when available |
| R | Open Run, or stop or restart the selected target |
| D | Scan a real project for devices |
| L or the bottom bar | Toggle the session panel |
| Wheel, arrows, Page Up / Page Down or scrollbar drag | Scroll through log output |
| End with the log focused | Follow the latest output |
| Drag, then press C or click the selection | Copy log text, table cells or project paths |
| Esc | Clear a selection, go back or close the current panel |
| Q outside dialogs or Ctrl+C | Quit and stop active runs, builds and uploads |

The minimum terminal size is 60 columns by 13 rows, or 16 rows while the update banner is visible. The log preserves the original line breaks on copy and supports terminal hyperlinks.

## Checks

```sh
npm run typecheck:tui
npm run test:tui
```

The tests use `createTestApp`, a temporary home and project files, and simulated commands for device discovery, credentials, signing, building, installation and store access. They run without a terminal, mobile SDKs, store accounts or a browser.
