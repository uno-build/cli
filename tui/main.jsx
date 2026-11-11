// The TUI of uno: runs the app of a project on the web and on iOS simulators and devices, like
// uno run, with the log of each one, and stops them. In a folder without a project, it offers to
// create one, like uno create, and then opens it. "uno" without a command opens the TUI in the
// folder it runs in (see bin/uno.js).
//
//   node --import ./tui/jsx.js tui/main.jsx [project folder]
//   npm run tui -- <project folder>      (the folder npm runs in, without one)
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { useEffect, useMemo, useState } from "react"
import { Box, Text, render, useApp, useFocusManager, useInput, useWindowSize } from "ink"
import { ARGS as CREATE_ARGS } from "../commands/create/args.mjs"
import { ARGS as RUN_ARGS, findDevice, setIosDevices } from "../commands/run/args.mjs"
import { Button } from "./components/Button.jsx"
import { DeviceList } from "./components/DeviceList.jsx"
import { Image } from "./components/Image.jsx"
import { LogView } from "./components/LogView.jsx"
import { LOGO_SIZE, Logo } from "./components/Logo.jsx"
import { QuestionsDialog } from "./components/QuestionsDialog.jsx"
import { Tab } from "./components/Tab.jsx"
import { FocusVisibility } from "./focus.js"
import { MouseContext, createMouseInput } from "./mouse.js"
import { Runner, findIosDevices, useTargets } from "./runner.js"
import { theme } from "./theme.js"

const START_DIR = resolve(process.argv[2] ?? process.env.INIT_CWD ?? process.cwd())
// The questions check folders against the current one, like uno create does with --dir.
process.chdir(START_DIR)

const RIGHT_COLUMN = 34
const CLOUD_ICON = new URL("./assets/cloud.png", import.meta.url)

const isProject = (dir) => existsSync(join(dir, "uno.config.json"))

// What the questions of uno run need before they are asked: the devices, looked up without
// blocking the TUI, as they take about a second, and each time the dialog opens, so that an
// iPhone plugged in meanwhile shows.
const RUN_PREPARE = {
    device: { text: "Looking for simulators and devices", run: async () => setIosDevices(await findIosDevices()) },
}

// What to run for the answers of the run dialog, as a target of the runner: "uno run" with every
// answer as a flag, so it asks nothing.
function runTarget({ platform, device, team }) {
    if (platform === "web") return { key: "web", label: "Web", detail: "browser", args: ["run", "web"] }
    const found = findDevice(device)
    return {
        key: `ios:${found.udid}`,
        label: found.name,
        detail: found.kind,
        args: ["run", "ios", "--device", found.udid, ...(team ? ["--team", team] : [])],
    }
}

// The answers of a dialog as the flags of their command.
const asFlags = (answers) => Object.entries(answers).flatMap(([name, value]) => [`--${name}`, value])

// A path that fits in `width` columns, cut from its start, which keeps the project in view.
function fitPath(path, width) {
    return path.length <= width ? path : `…${path.slice(-(width - 1))}`
}

// The folder in view, and quitting: it stops whatever any screen runs first.
function App() {
    const { exit } = useApp()
    const [dir, setDir] = useState(START_DIR)
    const [quitting, setQuitting] = useState(false)

    const quit = () => {
        if (quitting) return
        setQuitting(true)
        Promise.all([...Runner.all].map((runner) => runner.stopAll())).then(() => exit())
    }

    useInput((input, key) => {
        if (key.ctrl && input === "c") quit()
    })

    const open = (projectDir) => {
        process.chdir(projectDir)
        setDir(projectDir)
    }

    return (
        <>
            <FocusVisibility />
            {isProject(dir) ? (
                <ProjectScreen key={dir} dir={dir} quitting={quitting} onQuit={quit} />
            ) : (
                <NoProjectScreen key={dir} dir={dir} quitting={quitting} onQuit={quit} onCreated={open} />
            )}
        </>
    )
}

// The rows of the start, without a project: Create project and the message, two rows apart.
const START_ROWS = 6

// Whether the logo fits over the start, with two rows under it, the hint at the bottom and a row
// above and below.
const fitsLogo = (columns, rows) => columns >= LOGO_SIZE.columns + 4 && rows >= LOGO_SIZE.rows + 2 + START_ROWS + 3

// A folder without uno.config.json: only that, and Create project, which asks the questions of
// uno create and runs it, with its log, and opens the project once it is made.
function NoProjectScreen({ dir, quitting, onQuit, onCreated }) {
    const { columns, rows } = useWindowSize()
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const [target] = useTargets(runner)
    const [mode, setMode] = useState("idle")
    const [projectDir, setProjectDir] = useState(null)
    const inert = mode !== "idle" || quitting

    useInput((input) => {
        if (!inert && input === "q") onQuit()
    })

    // Back from the dialog or from a failed create, the focus goes back to the button.
    useEffect(() => {
        if (mode === "idle") focus("create")
    }, [mode])

    // Done: uno create exits with 0 once it installed the dependencies.
    const done = target?.status === "exited" && projectDir && isProject(projectDir)
    useEffect(() => {
        if (done) onCreated(projectDir)
    }, [done])

    const create = (answers) => {
        setProjectDir(resolve(dir, answers.dir))
        runner.start({ key: "create", label: answers.name, detail: answers.dir, args: ["create", ...asFlags(answers)] })
        setMode("creating")
    }

    const failed = mode === "creating" && target && !target.process && !done
    const logo = fitsLogo(columns, rows)
    // Centred, an odd number of rows left over would put the start at half a row, which Ink rounds
    // down for the text and up for the boxes, so they come out a row closer or further apart: the
    // odd one goes at the bottom. Below the content are the rows of the hint.
    const content = START_ROWS + (logo ? LOGO_SIZE.rows + 2 : 0)
    const odd = (rows - 1 - content) % 2
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            {mode === "creating" ? (
                <Box flexGrow={1} flexBasis={0} flexDirection="column" paddingX={2} paddingY={1} gap={1} overflow="hidden">
                    <LogView
                        source="create"
                        title="CREATE"
                        right={target ? `${target.label} (${target.detail})` : undefined}
                        lines={target?.lines ?? []}
                        flexGrow={1}
                    />
                    <Box flexShrink={0} justifyContent="center">
                        {failed ? (
                            <Button id="back" label="Back" tall autoFocus onPress={() => setMode("idle")} />
                        ) : (
                            <Text color={theme.text.tertiary}>Creating the project…</Text>
                        )}
                    </Box>
                </Box>
            ) : (
                <Box
                    flexGrow={1}
                    flexDirection="column"
                    alignItems="center"
                    justifyContent="center"
                    gap={1}
                    paddingBottom={odd}
                >
                    {logo && (
                        <Box marginBottom={1}>
                            <Logo />
                        </Box>
                    )}
                    {/* As wide as the logo, which it sits under. */}
                    <Box width={LOGO_SIZE.columns}>
                        <Button
                            id="create"
                            label="Create project"
                            variant="primary"
                            tall
                            grow
                            autoFocus
                            inert={inert}
                            onPress={() => setMode("dialog")}
                        />
                    </Box>
                    <Box marginTop={1}>
                        <Text color={theme.text.tertiary}>There is no uno.config.json in this folder</Text>
                    </Box>
                </Box>
            )}

            {/* The row stays while the dialog is open, empty, so nothing moves under it. */}
            <Box flexShrink={0} height={1} paddingX={2}>
                {quitting ? (
                    <Text color={theme.status.warning}>Closing…</Text>
                ) : (
                    mode === "idle" && <Hint keys="q">quit</Hint>
                )}
            </Box>

            {mode === "dialog" && (
                <QuestionsDialog
                    ARGS={CREATE_ARGS}
                    title="CREATE"
                    note="uno create"
                    onSubmit={create}
                    onCancel={() => setMode("idle")}
                />
            )}
        </Box>
    )
}

// A project: its log and the targets it runs, with Run, and the Cloud tab.
function ProjectScreen({ dir, quitting, onQuit }) {
    const { columns, rows } = useWindowSize()
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const targets = useTargets(runner)
    const [tab, setTab] = useState("local")
    const [selected, setSelected] = useState(null)
    const [dialog, setDialog] = useState(false)
    const inert = dialog || quitting

    // The log shows the target selected, or else the last one run.
    const current = targets.find((target) => target.key === selected) ?? targets.at(-1)

    useInput((input) => {
        if (inert) return
        if (input === "q") onQuit()
        else if (input === "r" && tab === "local") setDialog(true)
        // Stop of the selected target, from the keyboard: the Stop buttons take clicks only.
        else if (input === "s" && tab === "local" && current?.status === "running") runner.stop(current.key)
    })

    // Back from the dialog, the focus goes back to Run.
    useEffect(() => {
        if (!dialog) focus("run")
    }, [dialog])

    const start = (answers) => {
        const target = runTarget(answers)
        runner.start(target)
        setSelected(target.key)
        setDialog(false)
    }

    const activeCount = [...Runner.all].reduce((count, runner) => count + runner.active.length, 0)
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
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
                    <Text color={theme.text.tertiary}>{fitPath(dir, Math.max(10, columns - 40))}</Text>
                </Box>
            </Box>

            {tab === "local" ? (
                <Box flexGrow={1} flexBasis={0} flexDirection="row" paddingX={2} paddingY={1} gap={2} overflow="hidden">
                    <LogView
                        source={current?.key}
                        title="LOGS"
                        right={current ? `${current.label} (${current.detail})` : undefined}
                        lines={current?.lines ?? []}
                        empty={<NothingRunning />}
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
                            <Button
                                id="run"
                                label="Run"
                                variant="primary"
                                grow
                                tall
                                autoFocus
                                inert={inert}
                                onPress={() => setDialog(true)}
                            />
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
                        {tab === "local" && current && <Hint keys="drag">copy</Hint>}
                        <Hint keys="tab">focus</Hint>
                        <Hint keys="q">quit</Hint>
                    </>
                )}
            </Box>

            {dialog && (
                <QuestionsDialog
                    ARGS={RUN_ARGS}
                    title="RUN"
                    note="uno run"
                    prepare={RUN_PREPARE}
                    onSubmit={start}
                    onCancel={() => setDialog(false)}
                />
            )}
        </Box>
    )
}

// The log before anything runs.
function NothingRunning() {
    return (
        <Box flexDirection="column" flexGrow={1} alignItems="center" justifyContent="center" gap={1}>
            <Text color={theme.text.secondary}>Nothing is running</Text>
            <Text color={theme.text.tertiary}>
                <Text color={theme.text.secondary}>r</Text> or <Text color={theme.text.secondary}>Run</Text> starts the app
            </Text>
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
process.on("exit", () => {
    for (const runner of Runner.all) runner.killAll()
})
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
