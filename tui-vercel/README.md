# Uno Run prototype

This is a separate implementation of the Run screen using Vercel's `tui` on Node.js 24 or newer. The regular `uno` command and `npm run tui` still use Ink. The prototype shares Uno's runner, log formatting, clipboard and colors. Its dependencies live here so the published CLI keeps its Node 22 support.

From the repository root, install the CLI dependencies as usual and then install the prototype once.

```sh
npm install --prefix tui-vercel
npm run tui:vercel
```

With no arguments, the demo starts with 5,000 simulated lines for Web. Run starts a simulated stream on the selected target. To exercise a real project, pass the directory containing its `uno.config.json`. Relative paths are resolved from the directory where you invoked npm.

```sh
npm run tui:vercel -- ./my-game
```

Web is available immediately. Scan runs `uno devices` for iOS simulators, Android emulators and connected Android devices. Confirming Run invokes the real `uno run` command, which opens the browser for Web or builds and launches the app on the chosen device. Use the Ink interface for physical iOS signing, builds, uploads and credentials.

| Control | Action |
| --- | --- |
| ↑ / ↓ or click | Select a target |
| Tab / Shift+Tab | Move focus between the list, log and buttons |
| R | Open the Run dialog or stop the selected target |
| Enter / Esc | Activate the focused button or dismiss the dialog |
| D | Scan a real project for devices |
| Wheel, arrows, Page Up / Page Down | Scroll through output |
| End with the log focused | Follow the latest output |
| Drag in the log, then C | Copy selected text without soft line breaks |
| Esc | Clear a selection |
| Q or Ctrl+C | Quit and stop active runs |

Minimum terminal size is 60 columns by 13 rows. The log uses terminal hyperlinks where supported. The scroll bar indicates position. Dragging it and selecting across other panels are outside this prototype.

## Checks

```sh
npm --prefix tui-vercel run typecheck
npm --prefix tui-vercel test
```

The tests use `createTestApp` and simulated discovery. They run without a terminal, mobile SDKs or a browser.
