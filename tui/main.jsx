// The TUI of uno: runs the app of a project on the web, on iOS simulators and devices and on
// Android emulators and devices, like uno run, with the log of each one, and stops them. In a
// folder without a project, it offers to create one, like uno create, and then opens it. "uno"
// without a command opens the TUI in the folder it runs in (see bin/uno.js).
//
//   node --import ./tui/jsx.js tui/main.jsx [project folder]
//   npm run tui -- <project folder>      (the folder npm runs in, without one)
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { useEffect, useMemo, useState } from "react"
import { Box, Text, render, useApp, useFocusManager, useInput, useWindowSize } from "ink"
import { ARGS as CREATE_ARGS } from "../commands/create/args.mjs"
import { ARGS as RUN_ARGS, findDevice, setDevices } from "../commands/run/args.mjs"
import { Button } from "./components/Button.jsx"
import { DeviceList } from "./components/DeviceList.jsx"
import { Image } from "./components/Image.jsx"
import { LogView } from "./components/LogView.jsx"
import { PathLabel } from "./components/PathLabel.jsx"
import { LOGO_SIZE } from "./components/Logo.jsx"
// The logo and its letters are out for now; to bring them back, see Header and NoProjectScreen.
// import { Letters, Logo } from "./components/Logo.jsx"
import { QuestionsDialog } from "./components/QuestionsDialog.jsx"
import { RecentList } from "./components/RecentList.jsx"
import { Tab } from "./components/Tab.jsx"
import { FocusVisibility } from "./focus.js"
import { MouseContext, createMouseInput } from "./mouse.js"
import { addRecent, readRecent, removeRecent } from "./recent.js"
import { Runner, findDevices, useTargets } from "./runner.js"
import { theme } from "./theme.js"

const START_DIR = resolve(process.argv[2] ?? process.env.INIT_CWD ?? process.cwd())
// The questions check folders against the current one, like uno create does with --dir.
process.chdir(START_DIR)

// The width of the column of what runs, left of the log.
const SIDE_COLUMN = 34
const CLOUD_ICON = new URL("./assets/cloud.png", import.meta.url)

const isProject = (dir) => existsSync(join(dir, "uno.config.json"))

// What the questions of uno run need before they are asked: the devices of the platform, looked up
// without blocking the TUI, as they take about a second, and each time the dialog opens, so that a
// device plugged in meanwhile shows.
const RUN_PREPARE = {
    device: {
        text: "Looking for devices",
        run: async ({ platform }) => setDevices(platform, await findDevices(platform)),
    },
}

// What to run for the answers of the run dialog, as a target of the runner: "uno run" with every
// answer as a flag, so it asks nothing.
function runTarget({ platform, device, team }) {
    if (platform === "web") return { key: "web", label: "Web", detail: "browser", args: ["run", "web"] }
    const found = findDevice(platform, device)
    return {
        key: `${platform}:${found.udid}`,
        label: found.name,
        detail: found.kind,
        args: ["run", platform, "--device", found.udid, ...(team ? ["--team", team] : [])],
    }
}

// The answers of a dialog as the flags of their command.
const asFlags = (answers) => Object.entries(answers).flatMap(([name, value]) => [`--${name}`, value])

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

    // A project that opens goes first in the list of the start screen: the folder where the TUI
    // starts, one opened from that list and one just created.
    useEffect(() => {
        if (isProject(dir)) addRecent(dir)
    }, [dir])

    return (
        <>
            <FocusVisibility />
            {isProject(dir) ? (
                <ProjectScreen key={dir} dir={dir} quitting={quitting} onQuit={quit} />
            ) : (
                <NoProjectScreen key={dir} dir={dir} quitting={quitting} onQuit={quit} onOpen={open} />
            )}
        </>
    )
}

// The header of both screens: the tabs, Local and Cloud, and `children` on the right, like the
// folder of the project. Four rows high, with its line.
// disabled: the tabs show, greyed, but cannot be used, where there is no project to run.
const HEADER_ROWS = 4
function Header({ tab, onTab, inert = false, disabled = false, children }) {
    return (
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
            {/* The tabs keep their width; what is on the right is cut to what they leave. */}
            <Box flexShrink={0}>
                {/* The letters of the logo, left of the tabs, parted from them by a line. With them,
                    the path of ProjectScreen fits in columns - 59 instead of columns - 40.
                <Box
                    paddingX={2}
                    borderStyle="single"
                    borderTop={false}
                    borderBottom={false}
                    borderLeft={false}
                    borderColor={theme.border.default}
                    borderBackgroundColor={theme.bg.page}
                >
                    <Letters />
                </Box>
                */}
                <Tab symbol="▣" label="Local" active={tab === "local"} onSelect={() => onTab("local")} inert={inert} disabled={disabled} />
                <Tab symbol="☁" label="Cloud" active={tab === "cloud"} onSelect={() => onTab("cloud")} inert={inert} disabled={disabled} />
            </Box>
            <Box paddingX={2} flexShrink={1}>
                {children}
            </Box>
        </Box>
    )
}

// The rows of the start, without a project: Create new project.
const START_ROWS = 3
const CREATE_LABEL = "Create new project"

// Whether the logo fits over the start, with two rows under it, between the header and the hint at
// the bottom, with a row above and below.
// const fitsLogo = (columns, rows) =>
//     columns >= LOGO_SIZE.columns + 4 && rows >= HEADER_ROWS + LOGO_SIZE.rows + 2 + START_ROWS + 1 + 2

// The projects opened before, each with whether it is still there.
const recentProjects = (list) => list.map((project) => ({ ...project, found: isProject(project.path) }))

// A folder without uno.config.json: the projects opened before, to open one of them again, and
// Create new project, which asks the questions of uno create and runs it, with its log, and opens
// the project once it is made.
function NoProjectScreen({ dir, quitting, onQuit, onOpen }) {
    const { columns, rows } = useWindowSize()
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const [target] = useTargets(runner)
    const [mode, setMode] = useState("idle")
    const [projectDir, setProjectDir] = useState(null)
    const [recent, setRecent] = useState(() => recentProjects(readRecent()))
    const inert = mode !== "idle" || quitting

    // As many of them as fit over Create new project, with a row between, and a row above and below.
    // The list takes four rows each, three and the one between, but for the last, and its frame.
    const free = rows - HEADER_ROWS - 1 - START_ROWS - 1 - 2
    const recentRows = Math.min(recent.length, Math.max(0, Math.floor((free - 1) / 4)))
    const recentHeight = 4 * recentRows + 1
    // The width of the list, and of Create new project under it.
    const startWidth = Math.min(40, columns - 4)

    useInput((input) => {
        if (!inert && input === "q") onQuit()
    })

    // Back from the dialog or from a failed create, the focus goes back to the list, or else to
    // the button, and so it does when the list empties.
    useEffect(() => {
        if (mode === "idle") focus(recentRows > 0 ? "recent" : "create")
    }, [mode, recentRows > 0])

    // Done: uno create exits with 0 once it installed the dependencies.
    const done = target?.status === "exited" && projectDir && isProject(projectDir)
    useEffect(() => {
        if (done) onOpen(projectDir)
    }, [done])

    const create = (answers) => {
        setProjectDir(resolve(dir, answers.dir))
        runner.start({ key: "create", label: answers.name, detail: answers.dir, args: ["create", ...asFlags(answers)] })
        setMode("creating")
    }

    const failed = mode === "creating" && target && !target.process && !done
    // With the logo:
    // const logo = fitsLogo(columns, rows)
    // const content = START_ROWS + (logo ? LOGO_SIZE.rows + 2 : 0)
    // Centred, an odd number of rows left over would put the start at half a row, which Ink rounds
    // down for the text and up for the boxes, so they come out a row closer or further apart: the
    // odd one goes at the bottom. Around the content are the header and the row of the hint.
    const content = START_ROWS + (recentRows > 0 ? recentHeight + 1 : 0)
    const odd = (rows - HEADER_ROWS - 1 - content) % 2
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            <Header disabled>
                <Text color={theme.status.warning} wrap="truncate-end">
                    No uno.config.json in this folder
                </Text>
            </Header>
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
                    {/* The logo, over Create new project, where it fits:
                    {logo && (
                        <Box marginBottom={1}>
                            <Logo />
                        </Box>
                    )}
                    */}
                    {recentRows > 0 && (
                        <RecentList
                            projects={recent}
                            rows={recentRows}
                            inert={inert}
                            onOpen={onOpen}
                            onRemove={(path) => setRecent(recentProjects(removeRecent(path)))}
                            width={startWidth}
                            height={recentHeight}
                            flexShrink={0}
                        />
                    )}
                    {/* As wide as the projects of the list over it, inside its frame, or else as the
                        logo, which sits over it when it shows, if its label fits. */}
                    <Box width={recentRows > 0 ? startWidth - 2 : Math.max(LOGO_SIZE.columns, CREATE_LABEL.length + 6)}>
                        <Button
                            id="create"
                            label={CREATE_LABEL}
                            variant="primary"
                            tall
                            grow
                            inert={inert}
                            onPress={() => setMode("dialog")}
                        />
                    </Box>
                </Box>
            )}

            {/* The row stays while the dialog is open, empty, so nothing moves under it. */}
            <Box flexShrink={0} height={1} paddingX={2} gap={3}>
                {quitting ? (
                    <Text color={theme.status.warning}>Closing…</Text>
                ) : (
                    mode === "idle" && (
                        <>
                            {recentRows > 0 && <Hint keys="enter">open</Hint>}
                            {recentRows > 0 && <Hint keys="del">remove</Hint>}
                            {recentRows > 0 && <Hint keys="tab">focus</Hint>}
                            <Hint keys="q">quit</Hint>
                        </>
                    )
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
    const [logFocused, setLogFocused] = useState(false)
    const inert = dialog || quitting

    // The log shows the target selected, or else the last one run.
    const current = targets.find((target) => target.key === selected) ?? targets.at(-1)

    useInput((input) => {
        if (inert) return
        if (input === "q") onQuit()
        else if (input === "r" && tab === "local") setDialog(true)
        // s stops the selected target while it runs, and starts it again once it is not.
        else if (input === "s" && tab === "local" && current?.status === "running") runner.stop(current.key)
        else if (input === "s" && tab === "local" && current && current.status !== "stopping") runner.start(current)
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
            <Header tab={tab} onTab={setTab} inert={inert}>
                <PathLabel path={dir} width={Math.max(10, columns - 40)} />
            </Header>

            {tab === "local" ? (
                <Box flexGrow={1} flexBasis={0} flexDirection="row" paddingX={2} paddingY={1} gap={2} overflow="hidden">
                    {/* What runs, on the left, and the log of the one selected in it on the right.
                        It ends a row above the logs: their bottom line runs through the middle of
                        its row, so the Run button lines up with the dark inside of the logs, which
                        ends above that row, instead of sticking out half a row below the line. */}
                    <Box width={SIDE_COLUMN} flexShrink={0} flexDirection="column" gap={1} marginBottom={1}>
                        <DeviceList
                            targets={targets}
                            selected={current?.key}
                            onSelect={setSelected}
                            onStop={(key) => runner.stop(key)}
                            onStart={(key) => runner.start(runner.targets.get(key))}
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

                    <LogView
                        source={current?.key}
                        title="LOGS"
                        right={current ? `${current.label} (${current.detail})` : undefined}
                        lines={current?.lines ?? []}
                        empty={<NothingRunning />}
                        inert={inert}
                        onFocusChange={setLogFocused}
                        flexGrow={1}
                    />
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
                        {tab === "local" && current && current.status !== "stopping" && (
                            <Hint keys="s">
                                {current.status === "running" ? "stop" : current.status === "failed" ? "retry" : "start"}
                            </Hint>
                        )}
                        {tab === "local" && current && logFocused && <Hint keys="arrows">scroll</Hint>}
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
