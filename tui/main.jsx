// The TUI of uno: runs the app of a project on the web, on iOS simulators and devices and on
// Android emulators and devices, like uno run, with the log of each one, and stops them. In a
// folder without a project, it offers to create one, like uno create, and then opens it. "uno"
// without a command opens the TUI in the folder it runs in (see bin/uno.js).
//
//   node --import ./tui/jsx.js tui/main.jsx [project folder]
//   npm run tui -- <project folder>      (the folder npm runs in, without one)
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { useEffect, useMemo, useRef, useState } from "react"
import { Box, Text, render, useApp, useBoxMetrics, useFocusManager, useInput, useWindowSize } from "ink"
import { ARGS as BUILD_ARGS } from "../commands/build/args.mjs"
import { ARGS as CREATE_ARGS } from "../commands/create/args.mjs"
import { ARGS as RUN_ARGS, findDevice, setDevices } from "../commands/run/args.mjs"
import { Button } from "./components/Button.jsx"
import { BUILD_STATUS, DeviceList, STATUS } from "./components/DeviceList.jsx"
import { Image } from "./components/Image.jsx"
import { LogView } from "./components/LogView.jsx"
import { PathLabel } from "./components/PathLabel.jsx"
// The logo is out for now; to bring it back, see NoProjectScreen.
// import { LOGO_SIZE, Logo } from "./components/Logo.jsx"
import { QuestionsDialog } from "./components/QuestionsDialog.jsx"
import { RECENT_TITLE_ROWS, RecentList } from "./components/RecentList.jsx"
import { Rule, VerticalRule } from "./components/Rule.jsx"
import { Tab } from "./components/Tab.jsx"
import { FocusVisibility } from "./focus.js"
import { MouseContext, createMouseInput } from "./mouse.js"
import { addRecent, projectName, readRecent, removeRecent } from "./recent.js"
import { Runner, findDevices, useTargets } from "./runner.js"
import { theme } from "./theme.js"

const START_DIR = resolve(process.argv[2] ?? process.env.INIT_CWD ?? process.cwd())
// The questions check folders against the current one, like uno create does with --dir.
process.chdir(START_DIR)

// The width of the column of what runs, left of the log.
const SIDE_COLUMN = 34
const CLOUD_ICON = new URL("./assets/cloud.png", import.meta.url)

const isProject = (dir) => existsSync(join(dir, "uno.config.json"))

// The folder of the start screen once a project closes: the one where the TUI starts, or the one
// that holds it when that is a project, so that a new project goes next to it.
const HOME_DIR = isProject(START_DIR) ? dirname(START_DIR) : START_DIR

// How many apps and builds, as words: 1 app, 2 apps and 1 build.
const countText = ({ apps, builds }) =>
    [apps && `${apps} app${apps === 1 ? "" : "s"}`, builds && `${builds} build${builds === 1 ? "" : "s"}`]
        .filter(Boolean)
        .join(" and ")

// What the screen of a project asks before closing while it runs apps or builds: whether to stop
// them, as a question of the dialog (see QuestionsDialog). counts: { apps, builds }.
const closeArgs = (counts) => {
    const one = counts.apps + counts.builds === 1
    return {
        close: {
            badge: "close",
            description: `${countText(counts)} ${one ? "is" : "are"} running`,
            options: [
                { value: "stop", label: `Stop ${one ? "it" : "them"} and close` },
                { value: "stay", label: "Cancel" },
            ],
            default: "stay",
        },
    }
}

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

// What to build for the answers of the build dialog, as a target of the runner: "uno build" with
// every answer as a flag, so it asks nothing. A build of each platform, and of each target of iOS,
// has a row of its own, which builds it again.
const PLATFORM_NAMES = { ios: "iOS", android: "Android", web: "Web" }
const BUILD_DETAILS = { android: "debug APK", web: "site" }
function buildTarget({ platform, target, team }) {
    const detail = platform === "ios" ? target : BUILD_DETAILS[platform]
    return {
        key: `${platform}:${detail}`,
        label: PLATFORM_NAMES[platform],
        detail,
        args: ["build", platform, ...(platform === "ios" ? ["--target", target] : []), ...(team ? ["--team", team] : [])],
    }
}

// What a build made, from its result: the .app of iOS, the APK of Android or the folder of the web.
const builtPath = (result) => result?.app ?? result?.apk ?? result?.dir

// Shows it in the Finder, selected; elsewhere, opens the folder that has it.
function reveal(file) {
    const [command, args] = process.platform === "darwin" ? ["open", ["-R", file]] : ["xdg-open", [dirname(file)]]
    spawn(command, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref()
}
const REVEAL_LABEL = process.platform === "darwin" ? "show in Finder" : "open folder"

// The answers of a dialog as the flags of their command.
const asFlags = (answers) => Object.entries(answers).flatMap(([name, value]) => [`--${name}`, value])

// The folder in view, and quitting: it stops whatever any screen runs first. Closing a project goes
// back to the start screen, in HOME_DIR.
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

    const close = () => {
        if (quitting) return
        process.chdir(HOME_DIR)
        setDir(HOME_DIR)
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
                <ProjectScreen key={dir} dir={dir} quitting={quitting} onClose={close} />
            ) : (
                <NoProjectScreen key={dir} dir={dir} quitting={quitting} onOpen={open} />
            )}
        </>
    )
}

// The header of both screens, like that of pine: a row with uno on the left and log in on the
// right, and a line under it. With a project open, a row under that line has its name and its
// tabs, run and build, on the left, and × close on the right, which closes it, like a window,
// and goes back to the start screen. Log in does nothing yet: logging in is to be designed, with
// uno Cloud.
// tab, onTab, onClose: those of the project, and without them there is no second row.
// name: that of the project, before its tabs, as in My Game / run build.
// inert: nothing in it takes focus, keys nor clicks, like while a dialog is open.
const HEADER_ROWS = 2
function Header({ name, tab, onTab, onClose, inert = false }) {
    return (
        <Box flexShrink={0} flexDirection="column">
            <Box height={1} paddingX={2} justifyContent="space-between" gap={2}>
                <Text color={theme.text.secondary}>uno</Text>
                <Button id="login" label="log in" variant="link" inert={inert} />
            </Box>
            {onTab && <Rule marginX={1} />}
            {onTab && (
                // A column less on the left: the space before the name keeps it in line with uno.
                // The name is cut at the end when the tabs and × close leave it no room.
                <Box height={1} paddingLeft={1} paddingRight={2} justifyContent="space-between" gap={2}>
                    <Box flexShrink={1} overflow="hidden">
                        {name && (
                            <Box flexShrink={1} overflow="hidden">
                                <Text color={theme.text.primary} bold wrap="truncate-end">
                                    {" "}
                                    {name}
                                </Text>
                            </Box>
                        )}
                        {name && (
                            <Box flexShrink={0}>
                                <Text color={theme.text.disabled}>{" / "}</Text>
                            </Box>
                        )}
                        <Box flexShrink={0} gap={1}>
                                <Tab label="run" active={tab === "run"} onSelect={() => onTab("run")} inert={inert} />
                            <Tab label="build" active={tab === "build"} onSelect={() => onTab("build")} inert={inert} />
                            {/* Cloud is hidden until there is something in it: its tab, which shows
                                <ComingSoon title="Cloud" icon={CLOUD_ICON} />. */}
                        </Box>
                    </Box>
                    <Button id="close" label="× close" variant="link" inert={inert} onPress={onClose} />
                </Box>
            )}
            <Rule marginX={1} />
        </Box>
    )
}

// The bottom of both screens, like that of pine: a line, and under it the folder in view and what
// goes on in it, with a dot between them. The folder takes what the rest leaves, losing its start
// when that is not enough but keeping its name (see PathLabel), and what still does not fit is
// cut at the end.
// parts: { text, color, bold }, or nothing for one that does not show.
const FOOTER_ROWS = 2
const DOT = " · "
function StatusBar({ path, parts }) {
    const leftRef = useRef(null)
    const { width } = useBoxMetrics(leftRef)
    const shown = parts.filter(Boolean)
    const rest = shown.reduce((sum, part) => sum + DOT.length + part.text.length, 0)
    const pieces = [
        path && <PathLabel path={path} width={Math.max(basename(path).length + 1, width - rest)} />,
        ...shown.map((part) => (
            <Text color={part.color} bold={part.bold}>
                {part.text}
            </Text>
        )),
    ].filter(Boolean)
    return (
        <Box flexShrink={0} flexDirection="column">
            <Rule marginX={1} />
            <Box height={1} paddingX={2}>
                <Box ref={leftRef} flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
                    <Text wrap="truncate-end">
                        {pieces.map((piece, i) => (
                            <Text key={i}>
                                {i > 0 && <Text color={theme.text.disabled}>{DOT}</Text>}
                                {piece}
                            </Text>
                        ))}
                    </Text>
                </Box>
            </Box>
        </Box>
    )
}

// The rows of the start, without a project: + create new project.
const START_ROWS = 1
const CREATE_LABEL = "+ create new project"

// Whether the logo fits over the start, with two rows under it, between the header and the bottom,
// with a row above and below.
// const fitsLogo = (columns, rows) =>
//     columns >= LOGO_SIZE.columns + 4 && rows >= HEADER_ROWS + LOGO_SIZE.rows + 2 + START_ROWS + 2 + FOOTER_ROWS

// The projects opened before, each with whether it is still there.
// The name is the one in its uno.config.json now, so that it changes with it.
const recentProjects = (list) =>
    list.map((project) => {
        const found = isProject(project.path)
        return { ...project, found, name: found ? projectName(project.path) : null }
    })

// A folder without uno.config.json: the projects opened before, to open one of them again, and
// Create new project, which asks the questions of uno create and runs it, with its log, and opens
// the project once it is made.
function NoProjectScreen({ dir, quitting, onOpen }) {
    const { columns, rows } = useWindowSize()
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const [target] = useTargets(runner)
    const [mode, setMode] = useState("idle")
    const [projectDir, setProjectDir] = useState(null)
    const [recent, setRecent] = useState(() => recentProjects(readRecent()))
    const inert = mode !== "idle" || quitting

    // As many of them as fit over + create new project, with a row between, and a row above and
    // below: a row each, under the title of the list (see RecentList).
    const body = rows - HEADER_ROWS - FOOTER_ROWS
    const recentRows = Math.min(recent.length, Math.max(0, body - 2 - RECENT_TITLE_ROWS - 1 - START_ROWS))
    const recentHeight = RECENT_TITLE_ROWS + recentRows
    // The width of the list, and of + create new project under it.
    const startWidth = Math.min(64, columns - 4)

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
    // odd one goes at the bottom. Around the content are the header and the bottom.
    const content = START_ROWS + (recentRows > 0 ? recentHeight + 1 : 0)
    const odd = (body - content) % 2
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            <Header inert={inert} />
            {mode === "creating" ? (
                <Box flexGrow={1} flexBasis={0} flexDirection="column" paddingX={2} paddingY={1} gap={1} overflow="hidden">
                    <LogView
                        source="create"
                        title={target?.label ?? "Create"}
                        note={target?.detail}
                        lines={target?.lines ?? []}
                        flexGrow={1}
                    />
                    {failed && <Button id="back" label="‹ back" variant="link" autoFocus onPress={() => setMode("idle")} />}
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
                    {/* Under the list, in line with the paths of its projects, after their ›. */}
                    <Box width={recentRows > 0 ? startWidth : undefined} paddingLeft={recentRows > 0 ? 2 : 0}>
                        <Button id="create" label={CREATE_LABEL} variant="link" inert={inert} onPress={() => setMode("dialog")} />
                    </Box>
                </Box>
            )}

            <StatusBar
                path={quitting ? null : dir}
                parts={
                    quitting
                        ? [{ text: "Closing…", color: theme.status.warning }]
                        : [
                              mode !== "creating"
                                  ? { text: "no uno.config.json in this folder", color: theme.status.warning }
                                  : failed
                                    ? { text: `could not create ${target.label}`, color: theme.status.danger }
                                    : { text: `creating ${target?.label}…`, color: theme.text.tertiary },
                          ]
                }
            />

            {mode === "dialog" && (
                <QuestionsDialog
                    ARGS={CREATE_ARGS}
                    title="Create"
                    note="uno create"
                    onSubmit={create}
                    onCancel={() => setMode("idle")}
                />
            )}
        </Box>
    )
}

// A project, with a tab for what it runs and one for what it builds. Each has a list on the left,
// with + run or + build under it, and the log of the one selected on the right.
// × close closes it, at once when nothing runs nor builds, and otherwise once they stop, after
// asking.
function ProjectScreen({ dir, quitting, onClose }) {
    const { columns, rows } = useWindowSize()
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const builder = useMemo(() => new Runner(dir), [dir])
    // That of uno.config.json, or the folder for a project without one, created before.
    const name = useMemo(() => projectName(dir) ?? basename(dir), [dir])
    const targets = useTargets(runner)
    const builds = useTargets(builder)
    const [tab, setTab] = useState("run")
    const [selected, setSelected] = useState(null)
    const [selectedBuild, setSelectedBuild] = useState(null)
    // The dialog open: null, "run" or "build".
    const [dialog, setDialog] = useState(null)
    // Closing while it runs apps or builds: null, or { apps, builds }, while asking, with stopping
    // once they stop.
    const [closing, setClosing] = useState(null)
    const inert = dialog !== null || closing !== null || quitting

    const counts = () => ({ apps: runner.active.length, builds: builder.active.length })

    const close = () => {
        const now = counts()
        if (now.apps + now.builds === 0) return onClose()
        setClosing(now)
    }

    const answerClose = ({ close }) => {
        if (close !== "stop") return setClosing(null)
        setClosing({ ...closing, stopping: true })
        Promise.all([runner.stopAll(), builder.stopAll()]).then(onClose)
    }

    // The log shows the target selected, or else the last one run, and so for builds.
    const current = targets.find((target) => target.key === selected) ?? targets.at(-1)
    const currentBuild = builds.find((build) => build.key === selectedBuild) ?? builds.at(-1)
    // One build at a time: iOS and Android bundle the same native bundle, in dist/.
    const building = builder.active.length > 0

    // Back from a dialog, and on a tab, the focus goes to + run or + build.
    useEffect(() => {
        if (!dialog && !closing) focus(tab)
    }, [dialog, closing, tab])

    const start = (answers) => {
        const target = runTarget(answers)
        runner.start(target)
        setSelected(target.key)
        setDialog(null)
    }

    const startBuild = (answers) => {
        const build = buildTarget(answers)
        if (!building) builder.start(build)
        setSelectedBuild(build.key)
        setDialog(null)
    }

    const stopping = quitting || closing?.stopping
    const stoppingCounts = closing?.stopping ? closing : counts()
    const shown = tab === "run" ? current : currentBuild
    const status = shown && (tab === "run" ? STATUS : BUILD_STATUS)[shown.status]
    const built = currentBuild?.status === "exited" && builtPath(currentBuild.result)
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            <Header name={name} tab={tab} onTab={setTab} onClose={close} inert={inert} />

            {tab === "run" ? (
                <Box flexGrow={1} flexBasis={0} flexDirection="row" paddingX={2} paddingY={1} overflow="hidden">
                    {/* What runs, on the left, and the log of the one selected in it on the right,
                        with a line between them. + run is in line with the dots of the list. */}
                    <Box width={SIDE_COLUMN} flexShrink={0} flexDirection="column" gap={1}>
                        <DeviceList
                            targets={targets}
                            selected={current?.key}
                            onSelect={setSelected}
                            onStop={(key) => runner.stop(key)}
                            onStart={(key) => runner.start(runner.targets.get(key))}
                            inert={inert}
                        />
                        <Box paddingLeft={2}>
                            <Button id="run" label="+ run" variant="link" autoFocus inert={inert} onPress={() => setDialog("run")} />
                        </Box>
                    </Box>

                    <VerticalRule marginX={2} />

                    <LogView
                        source={current?.key}
                        title={current ? current.label : "Logs"}
                        note={current?.detail}
                        lines={current?.lines ?? []}
                        empty={<NothingRunning />}
                        inert={inert}
                        flexGrow={1}
                    />
                </Box>
            ) : (
                <Box flexGrow={1} flexBasis={0} flexDirection="row" paddingX={2} paddingY={1} overflow="hidden">
                    {/* The builds, as the targets of run, with how long each took. While one
                        builds, + build and build again wait for it. */}
                    <Box width={SIDE_COLUMN} flexShrink={0} flexDirection="column" gap={1}>
                        <DeviceList
                            targets={builds}
                            selected={currentBuild?.key}
                            onSelect={setSelectedBuild}
                            onStop={(key) => builder.stop(key)}
                            onStart={(key) => !building && builder.start(builder.targets.get(key))}
                            statuses={BUILD_STATUS}
                            inert={inert}
                        />
                        <Box paddingLeft={2}>
                            <Button
                                id="build"
                                label="+ build"
                                variant="link"
                                disabled={building}
                                inert={inert}
                                onPress={() => setDialog("build")}
                            />
                        </Box>
                    </Box>

                    <VerticalRule marginX={2} />

                    <LogView
                        source={currentBuild?.key}
                        title={currentBuild ? currentBuild.label : "Logs"}
                        note={currentBuild?.detail}
                        right={
                            built && (
                                <Button id="reveal" label={REVEAL_LABEL} variant="link" inert={inert} onPress={() => reveal(built)} />
                            )
                        }
                        lines={currentBuild?.lines ?? []}
                        empty={<NothingBuilt />}
                        inert={inert}
                        flexGrow={1}
                    />
                </Box>
            )}

            <StatusBar
                path={quitting ? null : dir}
                parts={
                    stopping
                        ? [
                              {
                                  text:
                                      stoppingCounts.apps + stoppingCounts.builds
                                          ? `Stopping ${countText(stoppingCounts)}…`
                                          : "Closing…",
                                  color: theme.status.warning,
                              },
                          ]
                        : [
                              shown && { text: shown.label, color: theme.text.secondary },
                              status && { text: status.word, color: status.color },
                          ]
                }
            />

            {dialog === "run" && (
                <QuestionsDialog
                    ARGS={RUN_ARGS}
                    title="Run"
                    note="uno run"
                    prepare={RUN_PREPARE}
                    onSubmit={start}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === "build" && (
                <QuestionsDialog
                    ARGS={BUILD_ARGS}
                    title="Build"
                    note="uno build"
                    onSubmit={startBuild}
                    onCancel={() => setDialog(null)}
                />
            )}

            {closing && !closing.stopping && (
                <QuestionsDialog
                    ARGS={closeArgs(closing)}
                    title="Close"
                    note={basename(dir)}
                    onSubmit={answerClose}
                    onCancel={() => setClosing(null)}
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
                <Text color={theme.brand.text}>+ run</Text> starts the app
            </Text>
        </Box>
    )
}

// The log before anything is built.
function NothingBuilt() {
    return (
        <Box flexDirection="column" flexGrow={1} alignItems="center" justifyContent="center" gap={1}>
            <Text color={theme.text.secondary}>Nothing is built</Text>
            <Text color={theme.text.tertiary}>
                <Text color={theme.brand.text}>+ build</Text> builds the app for iOS, Android or the web
            </Text>
        </Box>
    )
}

// A tab with nothing in it yet: its title, under its icon when it has one, and Coming soon.
function ComingSoon({ title, icon }) {
    return (
        <Box flexGrow={1} flexBasis={0} flexDirection="column" alignItems="center" justifyContent="center" gap={1} overflow="hidden">
            {icon && <Image src={icon} />}
            <Text color={theme.text.primary} bold>
                {title}
            </Text>
            <Text color={theme.text.tertiary}>Coming soon</Text>
        </Box>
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
