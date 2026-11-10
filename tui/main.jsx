// The TUI of uno: runs the app of a project on the web and on iOS simulators and devices, like
// uno run, with the log of each one, and stops them. "uno" without a command opens it, in the
// folder it runs in (see bin/uno.js).
//
//   node --import ./tui/jsx.js tui/main.jsx [project folder]
//   npm run tui -- <project folder>      (the folder npm runs in, without one)
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { useEffect, useState } from "react"
import { Box, Text, render, useApp, useFocusManager, useInput, useWindowSize } from "ink"
import { findDevice } from "../commands/run/args.mjs"
import { Button } from "./components/Button.jsx"
import { DeviceList } from "./components/DeviceList.jsx"
import { Image } from "./components/Image.jsx"
import { LogView } from "./components/LogView.jsx"
import { RunDialog } from "./components/RunDialog.jsx"
import { Tab } from "./components/Tab.jsx"
import { FocusVisibility } from "./focus.js"
import { MouseContext, createMouseInput } from "./mouse.js"
import { Runner, useTargets } from "./runner.js"
import { theme } from "./theme.js"

const PROJECT_DIR = resolve(process.argv[2] ?? process.env.INIT_CWD ?? process.cwd())
const IS_PROJECT = existsSync(join(PROJECT_DIR, "uno.config.json"))
const RIGHT_COLUMN = 34

const CLOUD_ICON = new URL("./assets/cloud.png", import.meta.url)

const runner = new Runner(PROJECT_DIR)

// What to run for the answers of the dialog, as a target of the runner: "uno run" with every
// answer as a flag, so it asks nothing.
function targetFor({ platform, device, team }) {
    if (platform === "web") return { key: "web", label: "Web", detail: "browser", args: ["web"] }
    const found = findDevice(device)
    return {
        key: `ios:${found.udid}`,
        label: found.name,
        detail: found.kind,
        args: ["ios", "--device", found.udid, ...(team ? ["--team", team] : [])],
    }
}

// A path that fits in `width` columns, cut from its start, which keeps the project in view.
function fitPath(path, width) {
    return path.length <= width ? path : `…${path.slice(-(width - 1))}`
}

function App() {
    const { exit } = useApp()
    const { columns, rows } = useWindowSize()
    const { focus } = useFocusManager()
    const targets = useTargets(runner)
    const [tab, setTab] = useState("local")
    const [selected, setSelected] = useState(null)
    const [dialog, setDialog] = useState(false)
    const [quitting, setQuitting] = useState(false)
    const inert = dialog || quitting

    // The log shows the target selected, or else the last one run.
    const current = targets.find((target) => target.key === selected) ?? targets.at(-1)

    const quit = () => {
        if (quitting) return
        setQuitting(true)
        runner.stopAll().then(() => exit())
    }

    useInput((input, key) => {
        if (key.ctrl && input === "c") return quit()
        if (inert) return
        if (input === "q") quit()
        else if (input === "r" && tab === "local") setDialog(true)
        // Stop of the selected target, from the keyboard: the Stop buttons take clicks only.
        else if (input === "s" && tab === "local" && current?.status === "running") runner.stop(current.key)
    })

    // Back from the dialog, the focus goes back to Run.
    useEffect(() => {
        if (!dialog) focus("run")
    }, [dialog])

    const start = (answers) => {
        const target = targetFor(answers)
        runner.start(target)
        setSelected(target.key)
        setDialog(false)
    }

    const activeCount = runner.active.length
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            <FocusVisibility />
            <Box
                flexShrink={0}
                justifyContent="space-between"
                alignItems="center"
                borderStyle="single"
                borderTop={false}
                borderLeft={false}
                borderRight={false}
                borderColor={theme.border.default}
                borderBackgroundColor={theme.bg.page}
            >
                <Box>
                    <Tab symbol="▣" label="Local" active={tab === "local"} onSelect={() => setTab("local")} inert={inert} />
                    <Tab symbol="☁" label="Cloud" active={tab === "cloud"} onSelect={() => setTab("cloud")} inert={inert} />
                </Box>
                <Box paddingX={2}>
                    <Text color={theme.text.tertiary}>{fitPath(PROJECT_DIR, Math.max(10, columns - 40))}</Text>
                </Box>
            </Box>

            {tab === "local" ? (
                <Box flexGrow={1} flexBasis={0} flexDirection="row" paddingX={2} paddingY={1} gap={2} overflow="hidden">
                    <LogView
                        source={current?.key}
                        title="LOGS"
                        right={current ? `${current.label} (${current.detail})` : undefined}
                        lines={current?.lines ?? []}
                        empty={<Empty />}
                        inert={inert}
                        flexGrow={1}
                    />

                    {/* It ends a row above the logs: their bottom line runs through the middle of
                        its row, so the Run button lines up with the dark inside of the logs, which
                        ends above that row, instead of sticking out half a row below the line. */}
                    <Box width={RIGHT_COLUMN} flexShrink={0} flexDirection="column" gap={1} marginBottom={1}>
                        <DeviceList
                            targets={targets}
                            selected={current?.key}
                            onSelect={setSelected}
                            onStop={(key) => runner.stop(key)}
                            inert={inert}
                        />
                        <Box>
                            <Button id="run" label="Run" grow tall autoFocus inert={inert} onPress={() => setDialog(true)} />
                        </Box>
                    </Box>
                </Box>
            ) : (
                <ComingSoon />
            )}

            <Box flexShrink={0} paddingX={2} gap={3}>
                {quitting ? (
                    <Text color={theme.status.warning}>
                        {activeCount ? `Stopping ${activeCount} app${activeCount === 1 ? "" : "s"}…` : "Closing…"}
                    </Text>
                ) : (
                    <>
                        {tab === "local" && <Hint keys="r">run</Hint>}
                        {tab === "local" && current?.status === "running" && <Hint keys="s">stop</Hint>}
                        {tab === "local" && current && <Hint keys="pgup pgdn shift+arrows">logs</Hint>}
                        <Hint keys="tab">focus</Hint>
                        <Hint keys="q">quit</Hint>
                    </>
                )}
            </Box>

            {dialog && <RunDialog onSubmit={start} onCancel={() => setDialog(false)} />}
        </Box>
    )
}

// The log before anything runs, or outside a project, where uno run has nothing to run.
function Empty() {
    return (
        <Box flexDirection="column" flexGrow={1} alignItems="center" justifyContent="center" gap={1}>
            {IS_PROJECT ? (
                <>
                    <Text color={theme.text.secondary}>Nothing is running</Text>
                    <Text color={theme.text.tertiary}>
                        <Text color={theme.text.secondary}>r</Text> or <Text color={theme.text.secondary}>Run</Text> starts the app
                    </Text>
                </>
            ) : (
                <>
                    <Text color={theme.status.warning}>There is no uno.config.json in this folder</Text>
                    <Text color={theme.text.tertiary}>npm run tui -- {"<project folder>"}</Text>
                </>
            )}
        </Box>
    )
}

function ComingSoon() {
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" alignItems="center" justifyContent="center" gap={1} overflow="hidden">
            <Image src={CLOUD_ICON} />
            <Text color={theme.text.primary} bold>
                Cloud
            </Text>
            <Text color={theme.text.tertiary}>Coming soon</Text>
        </Box>
    )
}

// A key hint: the key as secondary text, what it does as tertiary.
function Hint({ keys, children }) {
    return (
        <Text>
            <Text color={theme.text.secondary}>{keys}</Text>
            <Text color={theme.text.tertiary}> {children}</Text>
        </Text>
    )
}

// If the TUI dies without quitting, like when its window closes, what it runs dies with it.
process.on("exit", () => runner.killAll())
for (const signal of ["SIGHUP", "SIGTERM"]) process.on(signal, () => process.exit(1))

const mouse = createMouseInput()
const app = render(
    <MouseContext.Provider value={mouse.events}>
        <App />
    </MouseContext.Provider>,
    // Ctrl+C quits through the App, which stops what runs first.
    { alternateScreen: true, stdin: mouse.stdin, exitOnCtrlC: false },
)
mouse.enable()
app.waitUntilExit().finally(mouse.disable)
