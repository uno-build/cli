// The TUI of uno: runs the app of a project on the web, on iOS simulators and devices and on
// Android emulators and devices, like uno run, with the log of each one, and stops them. In a
// folder without a project, it offers to create one, like uno create, and then opens it. "uno"
// without a command opens the TUI in the folder it runs in (see bin/uno.js).
//
//   node --import ./tui/jsx.js tui/main.jsx [project folder]
//   npm run tui -- <project folder>      (the folder npm runs in, without one)
import { existsSync, statSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
    Box,
    Text,
    render,
    useApp,
    useBoxMetrics,
    useFocusManager,
    useInput,
    useWindowSize,
} from 'ink'
import { ARGS as CREATE_ARGS } from '../commands/create/args.mjs'
import { ARGS as RUN_ARGS, deviceOption, devicesOfKinds, findDevice, setDevices } from '../commands/run/args.mjs'
import { installTarget, listBuilds } from '../lib/builds.js'
import { Button } from './components/Button.jsx'
import { CredentialsTab } from './components/CredentialsTab.jsx'
import { BuildTable, builtFile, resultOf } from './components/BuildTable.jsx'
import { SubmitTable } from './components/SubmitTable.jsx'
import { DeviceList, subtitle, targetTitle, targetVersion } from './components/DeviceList.jsx'
import { Image } from './components/Image.jsx'
import { LogView } from './components/LogView.jsx'
import { PathLabel } from './components/PathLabel.jsx'
// The logo is out for now; to bring it back, see NoProjectScreen.
// import { LOGO_SIZE, Logo } from "./components/Logo.jsx"
import { QuestionsDialog } from './components/QuestionsDialog.jsx'
import { RecentList, recentListFits, recentListHeight } from './components/RecentList.jsx'
import { Sentence } from './components/Sentence.jsx'
import { Selectable, SelectionGroup, SelectionProvider } from './components/Selectable.jsx'
import { Rule, VerticalRule } from './components/Rule.jsx'
import {
    BAR_ROWS,
    CommandBar,
    SelectionToast,
    SessionPanel,
    panelHeight,
} from './components/Session.jsx'
import { Tab, Tabs } from './components/Tab.jsx'
import { UPDATE_BANNER_ROWS, UpdateBanner, useUpdate } from './components/UpdateBanner.jsx'
import { FocusVisibility } from './focus.js'
import { MouseContext, createMouseInput } from './mouse.js'
import { projectPackageName } from '../lib/google.js'
import {
    forgetRecent,
    projectName,
    recentProjects,
    rememberProject,
} from '../lib/projects.js'
import { appIdArg } from './app-id.js'
import { createBuildWorkflow, mergeBuilds, historyId, PLATFORM_NAMES } from './build.js'
import { Runner, findDevices, runUno, useTargets } from './runner.js'
import { SCREEN_MARGIN, theme } from './theme.js'

const START_DIR = resolve(process.argv[2] ?? process.env.INIT_CWD ?? process.cwd())
// The questions check folders against the current one, like uno create does with --dir.
process.chdir(START_DIR)

// The width of the column of what runs, left of the log.
const SIDE_COLUMN = 34
const CLOUD_ICON = new URL('./assets/cloud.png', import.meta.url)

const isProject = (dir) => existsSync(join(dir, 'uno.config.json'))

// How many apps, builds and uploads, as words: 1 app, 2 apps and 1 build, 1 app, 1 build and 1 upload.
const countText = ({ apps, builds, uploads }) => {
    const words = [
        apps && `${apps} app${apps === 1 ? '' : 's'}`,
        builds && `${builds} build${builds === 1 ? '' : 's'}`,
        uploads && `${uploads} upload${uploads === 1 ? '' : 's'}`,
    ].filter(Boolean)
    return words.length > 1
        ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
        : words.join('')
}

// What the questions of uno run need before they are asked: the devices of the platform, looked up
// without blocking the TUI, as they take about a second, and each time the dialog opens, so that a
// device plugged in meanwhile shows.
const RUN_PREPARE = {
    device: {
        text: 'Looking for devices',
        run: async ({ platform }) => setDevices(platform, await findDevices(platform)),
    },
}

// What to run for the answers of the run dialog, as a target of the runner: "uno run" with every
// answer as a flag, so it asks nothing. build: the id of a build of the history to install and run
// as it is, with --build, instead of building the app.
function runTarget({ platform, device, team, build }) {
    const from = build ? ['--build', build] : []
    if (platform === 'web')
        return { key: 'web', label: 'Web', detail: 'Browser', platformName: 'Web', args: ['run', ...from, '--platform', 'web'] }
    const found = findDevice(platform, device)
    return {
        key: `${platform}:${found.udid}`,
        label: found.name,
        detail: found.kind,
        platformName: PLATFORM_NAMES[platform],
        os: found.os,
        args: [
            'run',
            ...from,
            '--platform',
            platform,
            '--device',
            found.udid,
            ...(team ? ['--team', team] : []),
        ],
    }
}

// The question of where a build of the history installs and runs, Run of the table of the builds: the devices of its platform of the kinds it takes (see installTarget), looked for first.
function installArgs({ platform, kinds }) {
    return {
        device: {
            badge: 'device',
            description: 'Where should it run?',
            options: () => devicesOfKinds(platform, kinds).map((device) => deviceOption(platform, device)),
            default: () => devicesOfKinds(platform, kinds)[0].udid,
        },
    }
}
const installPrepare = ({ platform }) => ({
    device: { text: 'Looking for devices', run: async () => setDevices(platform, await findDevices(platform)) },
})

// The questions of the run dialog: those of uno run, and the app id, when an iPhone or an iPad runs
// it, which Xcode registers in the team that signs it, while the project has the provisional one.
const RUN_DIALOG_ARGS = {
    ...RUN_ARGS,
    'app-id': appIdArg(
        (args) => args.platform === 'ios' && findDevice('ios', args.device)?.kind === 'device',
        { team: (args) => args.team },
    ),
}

// The answers of a dialog as the flags of their command.

const asFlags = (answers) =>
    Object.entries(answers).flatMap(([name, value]) => [`--${name}`, value])

// The folder in view, Account over it when open, the bar of the commands under them, with their
// panel over everything when open (see Session.jsx), and quitting: it stops whatever any screen
// runs first. A project opened stays open: there is no going back to the start screen from it.
// Account covers the screen without closing it, so that what the project runs goes on meanwhile,
// and so does the panel. While a dialog is open, the bar takes no clicks nor keys.
function App() {
    const { exit } = useApp()
    const { columns, rows } = useWindowSize()
    const [dir, setDir] = useState(START_DIR)
    const [quitting, setQuitting] = useState(false)
    const [account, setAccount] = useState(false)
    // The panel of the commands, when open: { initial }, the id of the command it opens on.
    const [logs, setLogs] = useState(null)
    // Whether a dialog is open, over the screen or over Account.
    const [screenModal, setScreenModal] = useState(false)
    const [accountModal, setAccountModal] = useState(false)
    const update = useUpdate()
    const { installing = false, restarting = false } = update ?? {}
    const updating = installing || restarting
    const covered = Boolean(logs) || updating
    const modal = account ? accountModal : screenModal

    // Let npm finish replacing the package if Ctrl+C arrives during an update. Otherwise,
    // show the result briefly and let the driver reopen the current project after Ink exits.
    useEffect(() => {
        if (installing) return
        if (quitting) {
            Promise.all([...Runner.all].map((runner) => runner.stopAll())).then(() => exit())
        } else if (restarting) {
            const timer = setTimeout(() => exit({ restart: dir }), 700)
            return () => clearTimeout(timer)
        }
    }, [quitting, installing, restarting, dir, exit])

    useInput((input, key) => {
        if (key.ctrl && input === 'c') setQuitting(true)
    })

    const open = (projectDir) => {
        process.chdir(projectDir)
        setDir(projectDir)
    }

    // A project that opens goes first in the list of the start screen: the folder where the TUI
    // starts, one opened from that list and one just created.
    useEffect(() => {
        if (isProject(dir)) rememberProject(dir, { opened: true })
    }, [dir])

    // The bar at the bottom takes the margin under it (see BAR_ROWS).
    const width = Math.max(0, columns - SCREEN_MARGIN * 2)
    const height = Math.max(0, rows - SCREEN_MARGIN)
    // The screens take what the command bar and the optional update banner leave.
    const screenHeight = Math.max(0, height - BAR_ROWS - (update ? UPDATE_BANNER_ROWS : 0))
    const logsHeight = panelHeight(height, screenHeight)

    return (
        <Box
            width={columns}
            height={rows}
            padding={SCREEN_MARGIN}
            paddingBottom={0}
            backgroundColor={theme.bg.page}
        >
            <Box width={width} height={height} flexDirection="column" overflow="hidden">
                <FocusVisibility />
                {update && (
                    <UpdateBanner
                        update={update}
                        width={width}
                        inert={quitting || modal || Boolean(logs)}
                        quitting={quitting}
                    />
                )}
                <Box width={width} height={screenHeight} flexShrink={0} flexDirection="column">
                    {isProject(dir) ? (
                        <ProjectScreen
                            key={dir}
                            dir={dir}
                            width={width}
                            height={screenHeight}
                            quitting={quitting}
                            covered={account || covered}
                            onAccount={(to) => setAccount(to ?? {})}
                            onModal={setScreenModal}
                            onLogs={(initial) => setLogs({ initial })}
                        />
                    ) : (
                        <NoProjectScreen
                            key={dir}
                            dir={dir}
                            width={width}
                            height={screenHeight}
                            quitting={quitting}
                            covered={account || covered}
                            onAccount={() => setAccount({})}
                            onOpen={open}
                            onModal={setScreenModal}
                        />
                    )}
                    {account && (
                        <AccountScreen
                            dir={dir}
                            to={account}
                            width={width}
                            height={screenHeight}
                            quitting={quitting}
                            covered={covered}
                            onModal={setAccountModal}
                            onClose={() => {
                                setAccount(false)
                                setAccountModal(false)
                            }}
                        />
                    )}
                </Box>
                <CommandBar
                    open={Boolean(logs)}
                    onToggle={(initial) => setLogs(logs ? null : { initial })}
                    inert={quitting || modal || updating}
                />
                {logs && (
                    <SessionPanel
                        top={height - BAR_ROWS - logsHeight}
                        width={width}
                        height={logsHeight}
                        initial={logs.initial}
                        onClose={() => setLogs(null)}
                    />
                )}
                {/* Over the bar, or over the panel while it is open, over everything. */}
                <SelectionToast
                    top={Math.max(0, height - BAR_ROWS - (logs ? logsHeight : 0) - 1)}
                    width={width}
                />
            </Box>
        </Box>
    )
}

// The header of both screens, like that of pine, in rows with a line under each: the project, its
// name, in white, and the path of its folder, in grey, on the left, and Account on the right, which
// opens the screen of the account; and then its tabs, run, build and submit. Without a project, the first
// row says on the left that the folder has no uno.config.json, in a quiet grey; there is no second. The
// path takes what the rest leaves, losing its start when that is not enough (see PathLabel).
// path, name: the folder and the name of the project, when one is open.
// note: what goes on, like Stopping 1 app…, in the place of Account.
// tab, onTab: those of the project, and without them there is no row of tabs.
// onAccount: opens the screen of the account.
// inert: nothing in it takes focus, keys nor clicks, like while a dialog is open.
const HEADER_ROWS = 2
function Header({ path, name, note, tab, onTab, onAccount, inert = false }) {
    const leftRef = useRef(null)
    const { width } = useBoxMetrics(leftRef)
    // The name keeps the room of the folder, which goes after it, and is cut at the end past that.
    const nameWidth = name
        ? Math.min(name.length, Math.max(1, width - 2 - (basename(path).length + 1)))
        : 0
    return (
        <Box flexShrink={0} flexDirection="column">
            <Box height={1} paddingX={2} justifyContent="space-between" gap={2}>
                <Box ref={leftRef} flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
                    {!onTab && (
                        <Text color={theme.text.tertiary} wrap="truncate-end">
                            No uno.config.json in this folder
                        </Text>
                    )}
                    {onTab && name && (
                        <Box flexShrink={0} width={nameWidth} marginRight={2}>
                            <Text color={theme.highlight} bold wrap="truncate-end">
                                {name}
                            </Text>
                        </Box>
                    )}
                    {onTab && path && (
                        <PathLabel
                            path={path}
                            width={width - (name ? nameWidth + 2 : 0)}
                            muted={Boolean(name)}
                            color={name ? theme.text.primary : undefined}
                        />
                    )}
                </Box>
                <Box flexShrink={0} gap={2}>
                    {note ? (
                        <Text color={theme.highlight}>{note}</Text>
                    ) : (
                        <Button
                            id="account"
                            label="☰ uno"
                            variant="link"
                            inert={inert}
                            onPress={onAccount}
                        />
                    )}
                </Box>
            </Box>
            <Rule marginX={1} />
            {onTab && (
                // A column less on the left: the space before the label of each tab keeps run in
                // line with the name.
                <Tabs>
                    <Tab
                        label="Run"
                        active={tab === 'run'}
                        onSelect={() => onTab('run')}
                        inert={inert}
                    />
                    <Tab
                        label="Build"
                        active={tab === 'build'}
                        onSelect={() => onTab('build')}
                        inert={inert}
                    />
                    <Tab
                        label="Submit"
                        active={tab === 'submit'}
                        onSelect={() => onTab('submit')}
                        inert={inert}
                    />
                    {/* Cloud is hidden until there is something in it: its tab, which shows
                        <ComingSoon title="Cloud" icon={CLOUD_ICON} />. */}
                </Tabs>
            )}
            {onTab && <Rule marginX={1} />}
        </Box>
    )
}

// The rows of the start, without a project: + create new project.
const START_ROWS = 1
const CREATE_LABEL = '+ Create new project'

// Whether the logo fits over the start, with two rows under it, between the header and the bottom,
// with a row above and below.
// const fitsLogo = (columns, rows) =>
//     columns >= LOGO_SIZE.columns + 4 && rows >= HEADER_ROWS + LOGO_SIZE.rows + 2 + START_ROWS + 2

// The projects opened before (see lib/projects.js), each with whether it is still there.
// The name is the one in its uno.config.json now, so that it changes with it.
const recentList = (list) =>
    recentProjects(list).map((project) => {
        const found = isProject(project.path)
        return { ...project, found, name: found ? projectName(project.path) : null }
    })

// A folder without uno.config.json: the projects opened before, to open one of them again, and
// Create new project, which asks the questions of uno create and runs it, with its log, and opens
// the project once it is made.
function NoProjectScreen({
    dir,
    width: columns,
    height: rows,
    quitting,
    covered,
    onAccount,
    onOpen,
    onModal,
}) {
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const [target] = useTargets(runner)
    const [mode, setMode] = useState('idle')
    const [projectDir, setProjectDir] = useState(null)
    const [recent, setRecent] = useState(() => recentList())
    const inert = mode !== 'idle' || quitting || covered

    useEffect(() => {
        onModal?.(mode === 'dialog')
    }, [mode])

    // As many of them as fit over + create new project, with a row between, and a row above and
    // below: two rows each, and a line between, under the title of the list (see RecentList).
    const body = rows - HEADER_ROWS
    const recentRows = Math.min(recent.length, recentListFits(body - 2 - 1 - START_ROWS))
    const recentHeight = recentListHeight(recentRows)
    // The width of the list, and of + create new project under it.
    const startWidth = Math.max(0, Math.min(64, columns - 4))

    // Back from the dialog or from a failed create, the focus goes back to the list, or else to
    // the button, and so it does when the list empties.
    useEffect(() => {
        if (mode === 'idle' && !covered) focus(recentRows > 0 ? 'recent' : 'create')
    }, [mode, covered, recentRows > 0])

    // Done: uno create exits with 0 once it installed the dependencies.
    const done = target?.status === 'exited' && projectDir && isProject(projectDir)
    useEffect(() => {
        if (done) onOpen(projectDir)
    }, [done])

    const create = (answers) => {
        setProjectDir(resolve(dir, answers.dir))
        runner.start({
            key: 'create',
            label: answers.title,
            detail: answers.dir,
            args: ['create', ...asFlags(answers)],
        })
        setMode('creating')
    }

    const failed = mode === 'creating' && target && !target.command && !done
    // With the logo:
    // const logo = fitsLogo(columns, rows)
    // const content = START_ROWS + (logo ? LOGO_SIZE.rows + 2 : 0)
    // Centred, an odd number of rows left over would put the start at half a row, which Ink rounds
    // down for the text and up for the boxes, so they come out a row closer or further apart: the
    // odd one goes at the bottom. Above the content is the header.
    const content = START_ROWS + (recentRows > 0 ? recentHeight + 1 : 0)
    const odd = (body - content) % 2
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            <Header note={quitting ? 'Closing…' : null} onAccount={onAccount} inert={inert} />
            <SelectionGroup inert={quitting || covered}>
                {mode === 'creating' ? (
                    <Box
                        flexGrow={1}
                        flexBasis={0}
                        flexDirection="column"
                        paddingX={2}
                        paddingY={1}
                        gap={1}
                        overflow="hidden"
                    >
                        <LogView
                            source="create"
                            title={target?.label ?? 'Create'}
                            note={target?.detail}
                            lines={target?.lines ?? []}
                            inert={quitting || covered}
                            flexGrow={1}
                        />
                        {failed && (
                            <Button
                                id="back"
                                label="‹ Back"
                                variant="link"
                                autoFocus
                                inert={quitting || covered}
                                onPress={() => setMode('idle')}
                            />
                        )}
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
                                onRemove={(path) => setRecent(recentList(forgetRecent(path)))}
                                width={startWidth}
                                height={recentHeight}
                                flexShrink={0}
                            />
                        )}
                        {/* Under the list, in line with the paths of its projects, after their ›,
                            its label after the cell of its fill. */}
                        <Box
                            width={recentRows > 0 ? startWidth : undefined}
                            paddingLeft={recentRows > 0 ? 1 : 0}
                        >
                            <Button
                                id="create"
                                label={CREATE_LABEL}
                                variant="tinted"
                                inert={inert}
                                onPress={() => setMode('dialog')}
                            />
                        </Box>
                    </Box>
                )}
            </SelectionGroup>

            {mode === 'dialog' && (
                <QuestionsDialog
                    ARGS={CREATE_ARGS}
                    title="Create"
                    note="uno create"
                    onSubmit={create}
                    onCancel={() => setMode('idle')}
                />
            )}
        </Box>
    )
}

// A project, with a tab for what it runs, one for what it builds and one for what goes to the stores.
// Run has a list on the left, with + run under it, and the log of the one selected on the right;
// build, a table of the builds (see BuildTable), and submit, one of the builds that go to a store,
// which it uploads (see SubmitTable), whose logs open in the panel of the session. onLogs(id): opens
// that panel on a command. onAccount: opens the screen of the account, which Submit opens too for a
// team key.
function ProjectScreen({
    dir,
    width: columns,
    height: rows,
    quitting,
    covered,
    onAccount,
    onModal,
    onLogs,
}) {
    const { focus } = useFocusManager()
    const runner = useMemo(() => new Runner(dir), [dir])
    const builder = useMemo(() => new Runner(dir), [dir])
    const { buildTarget, askApple, args: BUILD_DIALOG_ARGS, prepare: BUILD_PREPARE } = useMemo(
        () => createBuildWorkflow(dir, runUno),
        [dir],
    )
    const submitter = useMemo(() => new Runner(dir), [dir])
    // That of uno.config.json, or the folder for a project without one, created before.
    const name = useMemo(() => projectName(dir) ?? basename(dir), [dir])
    const targets = useTargets(runner)
    const sessionBuilds = useTargets(builder)
    const submits = useTargets(submitter)
    const [tab, setTab] = useState('run')
    // The builds of the history, read again on the tabs of the builds and of submit and when one of
    // the session ends, which has its own row instead; then the ones of the session, oldest first.
    const ended = sessionBuilds.filter((build) => build.status !== 'running').length
    // Changes when a build is deleted, which reads the history again.
    const [deleted, setDeleted] = useState(0)
    const history = useMemo(() => (tab === 'run' ? [] : listBuilds(dir)), [dir, tab, ended, deleted])
    const builds = useMemo(() => mergeBuilds(history, sessionBuilds), [history, sessionBuilds])
    const [selected, setSelected] = useState(null)
    const [selectedBuild, setSelectedBuild] = useState(null)
    // The platform of the tab of submit, iOS or Android.
    const [submitPlatform, setSubmitPlatform] = useState('ios')
    // The dialog open: null, "run", "build", or { install, ARGS, prepare }, of the build to install.
    const [dialog, setDialog] = useState(null)
    const inert = dialog !== null || quitting || covered

    useEffect(() => {
        onModal?.(dialog !== null)
    }, [dialog])

    const counts = () => ({
        apps: runner.active.length,
        builds: builder.active.length,
        uploads: submitter.active.length,
    })

    // The log shows the target selected, or else the last one run, and so for builds.
    const current = targets.find((target) => target.key === selected) ?? targets.at(-1)
    // One build at a time: iOS and Android bundle the same native bundle, in dist/.
    const building = builder.active.length > 0

    // Back from a dialog, and on a tab, the focus goes to + run, + build, or the table of submit
    // when it has anything.
    useEffect(() => {
        if (!dialog && !covered) focus(tab)
    }, [dialog, covered, tab])

    const start = (answers) => {
        const target = runTarget(answers)
        runner.start(target)
        setSelected(target.key)
        setDialog(null)
    }

    const startBuild = (answers) => {
        setDialog(null)
        if (building) return
        const build = buildTarget(answers)
        builder.start(build)
        setSelectedBuild(build.key)
    }

    // Installs a build of the history and runs it, in the tab of Run, as + Run does: on the device asked
    // for, or for the web its site in the browser, which needs no question.
    const install = (build, device) => {
        const id = build.id ?? historyId(build)
        const { platform } = installTarget(resultOf(build))
        const target = runTarget({ platform, device, build: id })
        setDialog(null)
        runner.start(target)
        setSelected(target.key)
        setTab('run')
    }
    const askInstall = (build) => {
        const target = installTarget(resultOf(build))
        if (target.reason) return
        if (target.platform === 'web') return install(build)
        setDialog({ install: build, ARGS: installArgs(target), prepare: installPrepare(target) })
    }

    // Deletes a build: its folder of the history, with uno builds, and its row. One of the
    // session that left no folder, cancelled or failed before it built, is only its row.
    const deleteBuild = (build) => {
        const id = build.id ?? historyId(build)
        const forget = () => {
            if (builder.targets.has(build.key)) builder.forget(build.key)
            setDeleted((count) => count + 1)
        }
        if (!id) return forget()
        runUno(['builds', '--action', 'delete', '--id', id], { cwd: dir })
            .catch(() => {})
            .finally(forget)
    }

    // A build of the session that goes to a store, uploaded with uno submit, as a build to test that
    // the store then takes into a release by hand: an .ipa to App Store Connect, followed until it is
    // in TestFlight, or an .aab to internal testing in Google Play, released to its testers, which
    // the Play Console promotes. One upload of each platform at a time, which the target of the
    // platform is, with the key of the build, so that the table knows it is the upload of that build
    // (see SubmitTable).
    const submit = (build) => {
        const platform = build.store
        const file = builtFile(build)
        if (!file || submitter.targets.get(platform)?.command) return
        const packageName = platform === 'android' ? projectPackageName(dir) : undefined
        submitter.start({
            key: platform,
            label: PLATFORM_NAMES[platform],
            detail: platform === 'android' ? 'Internal testing' : 'App Store',
            args: [
                'submit',
                '--platform',
                platform,
                '--action',
                'upload',
                '--file',
                relative(dir, file),
                ...(platform === 'android'
                    ? packageName
                        ? ['--package', packageName]
                        : []
                    : ['--wait']),
            ],
            build: build.key,
        })
    }

    const stoppingCounts = counts()
    return (
        <Box width={columns} height={rows} flexDirection="column" backgroundColor={theme.bg.page}>
            <Header
                path={dir}
                name={name}
                note={
                    quitting
                        ? stoppingCounts.apps + stoppingCounts.builds + stoppingCounts.uploads
                            ? `Stopping ${countText(stoppingCounts)}…`
                            : 'Closing…'
                        : null
                }
                tab={tab}
                onTab={setTab}
                onAccount={onAccount}
                inert={inert}
            />

            <SelectionGroup inert={inert}>
                {tab === 'run' ? (
                    <Box
                        flexGrow={1}
                        flexBasis={0}
                        flexDirection="row"
                        paddingX={2}
                        paddingY={1}
                        overflow="hidden"
                    >
                        {/* What runs, on the left, and the log of the one selected in it on the
                            right, with a line between them. + Run is in line with the rows of the
                            list. */}
                        <Box width={SIDE_COLUMN} flexShrink={0} flexDirection="column" gap={1}>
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
                                    label="+ Run"
                                    variant="tinted"
                                    autoFocus
                                    inert={inert}
                                    onPress={() => setDialog('run')}
                                />
                            </Box>
                        </Box>

                        <VerticalRule marginX={2} />

                        <LogView
                            source={current?.key}
                            title={current ? targetTitle(current) : 'Logs'}
                            version={current && targetVersion(current)}
                            note={current && subtitle(current)}
                            lines={current?.lines ?? []}
                            empty={<NothingRunning onRun={() => setDialog('run')} inert={inert} />}
                            inert={inert}
                            flexGrow={1}
                        />
                    </Box>
                ) : tab === 'build' ? (
                    <BuildTable
                        builds={builds}
                        dir={dir}
                        selected={selectedBuild}
                        onSelect={setSelectedBuild}
                        building={building}
                        onCancel={(key) => builder.stop(key)}
                        onDelete={deleteBuild}
                        onInstall={askInstall}
                        onAccount={onAccount}
                        onNew={() => {
                            askApple()
                            setDialog('build')
                        }}
                        inert={inert}
                    />
                ) : (
                    <SubmitTable
                        dir={dir}
                        builds={builds}
                        submits={submits}
                        platform={submitPlatform}
                        onPlatform={setSubmitPlatform}
                        onSubmit={submit}
                        onCancel={(key) => submitter.stop(key)}
                        onLogs={onLogs}
                        onAccount={onAccount}
                        onBuild={() => setTab('build')}
                        inert={inert}
                    />
                )}
            </SelectionGroup>

            {dialog === 'run' && (
                <QuestionsDialog
                    ARGS={RUN_DIALOG_ARGS}
                    title="Run"
                    note="uno run"
                    prepare={RUN_PREPARE}
                    onSubmit={start}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog?.install && (
                <QuestionsDialog
                    ARGS={dialog.ARGS}
                    title="Run"
                    note={`uno run --build ${dialog.install.id ?? historyId(dialog.install)}`}
                    prepare={dialog.prepare}
                    onSubmit={({ device }) => install(dialog.install, device)}
                    onCancel={() => setDialog(null)}
                />
            )}

            {dialog === 'build' && (
                <QuestionsDialog
                    ARGS={BUILD_DIALOG_ARGS}
                    title="Build"
                    note="uno build"
                    prepare={BUILD_PREPARE}
                    onSubmit={startBuild}
                    onCancel={() => setDialog(null)}
                    onLink={(to) => {
                        setDialog(null)
                        onAccount(to)
                    }}
                />
            )}
        </Box>
    )
}

// The account, over the screen in view, which stays as it is under it: Account and × close, which
// closes it, like a window, and Esc too; then its tabs, credentials, the ones uno keeps (see
// CredentialsTab), and cloud, to log in to uno Cloud, with nothing in it yet.
// dir: the folder open, whose project credentials offers to make or import a key for.
const ACCOUNT_TABS = [
    { value: 'credentials', title: 'Build Credentials' },
    { value: 'cloud', title: 'Cloud', icon: CLOUD_ICON },
]
// covered: the panel of the commands is over it, and it takes no keys nor clicks; once it closes,
// the focus goes back to × close. onModal: whether a dialog of a tab is open.
function AccountScreen({ dir, to, width: columns, height: rows, quitting, covered, onModal, onClose }) {
    const { focus } = useFocusManager()
    const [tab, setTab] = useState('credentials')
    // A dialog of a tab is open over it: Esc goes back in it, and nothing else takes keys nor clicks.
    const [modal, setModal] = useState(false)
    const inert = quitting || modal || covered
    const current = ACCOUNT_TABS.find((one) => one.value === tab)

    useEffect(() => {
        if (!quitting && !covered) focus('account-close')
    }, [covered])

    useEffect(() => {
        onModal?.(modal)
    }, [modal])

    useInput(
        (_input, key) => {
            if (key.escape) onClose()
        },
        { isActive: !inert },
    )

    return (
        <Box
            position="absolute"
            top={0}
            left={0}
            width={columns}
            height={rows}
            flexDirection="column"
            backgroundColor={theme.bg.page}
        >
            <Box flexShrink={0} flexDirection="column">
                <Box height={1} paddingX={2} justifyContent="space-between" gap={2}>
                    <Text color={theme.text.primary} bold>
                        uno
                    </Text>
                    {quitting ? (
                        <Text color={theme.highlight}>Closing…</Text>
                    ) : (
                        <Button
                            id="account-close"
                            label="× Close"
                            variant="link"
                            inert={inert}
                            onPress={onClose}
                        />
                    )}
                </Box>
                <Rule marginX={1} />
                <Tabs>
                    {ACCOUNT_TABS.map((one) => (
                        <Tab
                            key={one.value}
                            label={one.title}
                            active={tab === one.value}
                            onSelect={() => setTab(one.value)}
                            inert={inert}
                        />
                    ))}
                </Tabs>
                <Rule marginX={1} />
            </Box>
            <SelectionGroup inert={inert}>
                {tab === 'credentials' ? (
                    <CredentialsTab dir={dir} to={to} inert={inert} onModal={setModal} />
                ) : (
                    <ComingSoon key={tab} title={current.title} icon={current.icon} />
                )}
            </SelectionGroup>
        </Box>
    )
}

// The log before anything runs, which a drag selects apart from the list next to it (see
// Selectable).
function NothingRunning({ onRun, inert }) {
    return (
        <SelectionGroup>
            <Box
                flexDirection="column"
                flexGrow={1}
                alignItems="center"
                justifyContent="center"
                gap={1}
            >
                <Selectable
                    align="center"
                    lines={[{ text: 'Nothing is running', color: theme.text.secondary }]}
                />
                <Sentence
                    align="center"
                    inert={inert}
                    parts={[{ link: '+ Run', onPress: onRun }, ' starts the app']}
                />
            </Box>
        </SelectionGroup>
    )
}

// A tab with nothing in it yet: its title, under its icon when it has one, and Coming soon.
function ComingSoon({ title, icon }) {
    return (
        <Box
            flexGrow={1}
            flexBasis={0}
            flexDirection="column"
            alignItems="center"
            justifyContent="center"
            gap={1}
            overflow="hidden"
        >
            {icon && <Image src={icon} />}
            <Selectable
                align="center"
                lines={[{ text: title, color: theme.text.primary, bold: true }]}
            />
            <Selectable
                align="center"
                lines={[{ text: 'Coming soon', color: theme.text.tertiary }]}
            />
        </Box>
    )
}

// If the TUI dies without quitting, like when its window closes, what it runs dies with it.
process.on('exit', () => {
    for (const runner of Runner.all) runner.killAll()
})
for (const signal of ['SIGHUP', 'SIGTERM']) process.on(signal, () => process.exit(1))

const mouse = createMouseInput()
const app = render(
    <MouseContext.Provider value={mouse.events}>
        <SelectionProvider>
            <App />
        </SelectionProvider>
    </MouseContext.Provider>,
    // Ctrl+C quits through the App, which stops what runs first. Each frame writes only the lines
    // that changed: rewriting the whole screen, as Ink does by default, erases it first, and a
    // terminal without synchronized output, like Terminal.app, shows it blank for a moment, which
    // with a spinner going, many times a second, flickers.
    { alternateScreen: true, stdin: mouse.stdin, exitOnCtrlC: false, incrementalRendering: true },
)
mouse.enable()
app.waitUntilExit()
    .finally(mouse.disable)
    .then((result) => {
        if (result?.restart && process.connected) process.send(result)
    })
