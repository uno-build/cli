import type { ResourcesUI } from 'uno/ui'
import {
    ANIMATION_SPEEDS,
    BUTTON_LOOKS,
    events,
    LIT,
    MODELS,
    type Model,
    type UIOptions,
    type WorldUI,
} from '../shared'

export type WorldPanel = Awaited<ReturnType<typeof createWorldPanel>>

// What the panel shows of the state that index.ts keeps, and what it does to change it.
export type WorldPanelOptions = {
    state: () => { shown: Model; animation: string | undefined; speed: number; paused: boolean }
    stepAnimation: (delta: -1 | 1) => void
    togglePause: () => void
    setSpeed: (speed: number) => void
}

type Node = NonNullable<ReturnType<WorldUI['ui']['create']>>
type ButtonLook = (typeof BUTTON_LOOKS)[keyof typeof BUTTON_LOOKS]
type ButtonControl = {
    node: Node
    refresh: () => void
    reset: () => void
}

const WORLD_UI_WIDTH = 320
const WORLD_UI_HEIGHT = 284
const WORLD_UI_DPR = 2
const WORLD_WIDTH = 1.57
const WORLD_HEIGHT = WORLD_WIDTH * (WORLD_UI_HEIGHT / WORLD_UI_WIDTH)
// The border of the inspector panel, lit while it is dragged.
const PANEL_BORDER = '4px solid #FFFFFF2E'
const PANEL_BORDER_DRAGGED = `4px solid ${LIT}`
// Between the title row and the divider in the header, as far as the panel spaces its sections.
const HEADER_GAP = '13px'

// The inspector panel in 3D world space beside the model, which the engine mounts on a plane in its
// scene: it opens when the model is selected, with an animation stepper, speed buttons, pause/play,
// and close, and it is dragged by its title bar.
export async function createWorldPanel(
    createWorldUI: NonNullable<UIOptions['createWorldUI']>,
    resources: ResourcesUI,
    { state, stepAnimation, togglePause, setSpeed }: WorldPanelOptions,
) {
    const world = await createWorldUI({
        resources,
        textureWidth: WORLD_UI_WIDTH * WORLD_UI_DPR,
        textureHeight: WORLD_UI_HEIGHT * WORLD_UI_DPR,
        worldWidth: WORLD_WIDTH,
        worldHeight: WORLD_HEIGHT,
    })
    const { ui } = world
    ui.setViewport(WORLD_UI_WIDTH, WORLD_UI_HEIGHT)
    ui.setDevicePixelRatio(WORLD_UI_DPR)

    const refreshers: Array<() => void> = []
    const buttons: ButtonControl[] = []

    const redraw = () => {
        ui.update()
        ui.draw()
    }

    // Creates an interactive button, updating its look on pointer hover, press, and active state.
    function createButton(
        parent: Node,
        {
            height,
            radius = '12px',
            looks = BUTTON_LOOKS,
            isActive,
            onLook,
        }: {
            height: string
            radius?: string
            looks?: { rest: ButtonLook; lit: ButtonLook; active: ButtonLook }
            isActive?: () => boolean
            onLook?: (look: ButtonLook, active: boolean) => void
        },
    ): ButtonControl {
        const node = ui.create()!
        node.style('height', height)
        node.style('alignItems', 'center')
        node.style('justifyContent', 'center')
        node.style('borderRadius', radius)
        parent.add(node)
        // It lights up with the pointer over it, a mouse, or while pressed, also by a finger.
        let over = false
        let pressed = false
        const refresh = () => {
            const active = Boolean(isActive?.())
            const look = looks[active ? 'active' : pressed || over ? 'lit' : 'rest']
            node.style('backgroundColor', look.background)
            node.style('border', look.border)
            onLook?.(look, active)
        }
        const updateLook = () => {
            refresh()
            redraw()
        }
        const reset = () => {
            over = false
            pressed = false
            refresh()
        }
        refresh()
        node.on('pointerover', () => ((over = true), updateLook()))
        node.on('pointerout', () => ((over = pressed = false), updateLook()))
        node.on('pointerdown', () => ((pressed = true), updateLook()))
        node.on('pointerup', () => ((pressed = false), updateLook()))
        node.on('pointercancel', () => ((over = pressed = false), updateLook()))
        refreshers.push(refresh)
        const control = { node, refresh, reset }
        buttons.push(control)
        return control
    }

    // Creates a horizontal `< Animation >` stepper inside the given container.
    function createStepper(
        parent: Node,
        {
            height,
            buttonSize,
            fontSize,
            background,
            border,
        }: {
            height: string
            buttonSize: string
            fontSize: string
            background: string
            border?: string
        },
    ) {
        const bar = ui.create()!
        bar.style('width', '100%')
        bar.style('height', height)
        bar.style('padding', '4px')
        bar.style('gap', '6px')
        bar.style('alignItems', 'center')
        bar.style('borderRadius', '10px')
        bar.style('backgroundColor', background)
        if (border) bar.style('border', border)
        parent.add(bar)

        const makeArrow = (symbol: '<' | '>', delta: -1 | 1) => {
            const arrow = ui.create()!
            arrow.style('fontFamily', 'ChangaOne')
            arrow.style('fontSize', fontSize)
            arrow.style('pointerEvents', 'none')
            arrow.text(symbol)
            const btn = createButton(bar, {
                height: buttonSize,
                radius: '7px',
                onLook: (look) => arrow.style('color', look.color),
            })
            btn.node.style('width', buttonSize)
            btn.node.style('flexShrink', '0')
            btn.node.add(arrow)
            btn.node.on('click', () => stepAnimation(delta))
        }

        makeArrow('<', -1)

        const name = ui.create()!
        name.style('flexGrow', '1')
        name.style('textAlign', 'center')
        name.style('fontFamily', 'ChangaOne')
        name.style('fontSize', fontSize)
        name.style('color', '#FFFFFF')
        name.style('pointerEvents', 'none')
        bar.add(name)

        makeArrow('>', 1)

        const sync = () => name.text(state().animation ?? '')
        sync()
        refreshers.push(sync)
        return bar
    }

    const panel = ui.create()!
    panel.style('width', '100%')
    panel.style('height', '100%')
    panel.style('flexDirection', 'column')
    panel.style('justifyContent', 'space-between')
    panel.style('padding', '16px')
    panel.style('borderRadius', '18px')
    panel.style('backgroundColor', '#0A0C14B3')
    panel.style('backgroundImage', 'dots')
    panel.style('backgroundSize', '16px 16px')
    panel.style('backgroundRepeat', 'repeat')
    panel.style('border', PANEL_BORDER)
    ui.root!.add(panel)

    // Header: model title + close button (deselects the model), down to the divider under them.
    // Dragging it, not the close button in it, moves the panel like the title bar of a window, with
    // its border lit.
    const header = ui.create()!
    header.style('flexDirection', 'column')
    header.style('gap', HEADER_GAP)
    // Over the padding of the panel above and beside it too.
    header.style('margin', '-16px -16px 0px')
    header.style('padding', '16px 16px 0px')
    panel.add(header)
    // The title row and the divider let the pointer through to the header.
    const titleRow = ui.create()!
    titleRow.style('width', '100%')
    titleRow.style('alignItems', 'center')
    titleRow.style('justifyContent', 'space-between')
    titleRow.style('pointerEvents', 'none')
    header.add(titleRow)
    const setBorder = (border: string) => {
        panel.style('border', border)
        redraw()
    }
    const dropped = () => setBorder(PANEL_BORDER)
    header.on('pointerdown', (event) => {
        if (event.target !== header) return
        const pointer = event.source_event as PointerEvent
        if (world.startDrag(pointer, dropped)) setBorder(PANEL_BORDER_DRAGGED)
    })

    const title = ui.create()!
    title.style('fontFamily', 'ChangaOne')
    title.style('fontSize', '20px')
    title.style('color', '#FFFFFF')
    title.style('pointerEvents', 'none')
    titleRow.add(title)
    const syncTitle = () => title.text(MODELS[state().shown].name.toUpperCase())
    syncTitle()
    refreshers.push(syncTitle)

    const closeText = ui.create()!
    closeText.style('fontFamily', 'ChangaOne')
    closeText.style('fontSize', '15px')
    closeText.style('pointerEvents', 'none')
    closeText.text('X')
    const closeBtn = createButton(titleRow, {
        height: '28px',
        radius: '7px',
        looks: {
            rest: BUTTON_LOOKS.rest,
            lit: BUTTON_LOOKS.active,
            active: BUTTON_LOOKS.active,
        },
        onLook: (look) => closeText.style('color', look.color),
    })
    closeBtn.node.style('width', '28px')
    closeBtn.node.add(closeText)
    closeBtn.node.on('click', () => events.emit('UI_SELECT', { selected: false }))

    const divider = ui.create()!
    divider.style('width', '100%')
    divider.style('height', '1px')
    divider.style('backgroundColor', '#FFFFFF20')
    divider.style('pointerEvents', 'none')
    header.add(divider)

    // Animation stepper section.
    const animGroup = ui.create()!
    animGroup.style('width', '100%')
    animGroup.style('flexDirection', 'column')
    animGroup.style('gap', '6px')
    panel.add(animGroup)

    const animHeading = ui.create()!
    animHeading.style('fontFamily', 'ChangaOne')
    animHeading.style('fontSize', '12px')
    animHeading.style('color', '#FFFFFF88')
    animHeading.style('pointerEvents', 'none')
    animHeading.text('ANIMATION')
    animGroup.add(animHeading)

    createStepper(animGroup, {
        height: '44px',
        buttonSize: '36px',
        fontSize: '17px',
        background: '#FFFFFF1F',
    })

    // Speed selector section.
    const speedGroup = ui.create()!
    speedGroup.style('width', '100%')
    speedGroup.style('flexDirection', 'column')
    speedGroup.style('gap', '6px')
    panel.add(speedGroup)

    const speedHeading = ui.create()!
    speedHeading.style('fontFamily', 'ChangaOne')
    speedHeading.style('fontSize', '12px')
    speedHeading.style('color', '#FFFFFF88')
    speedHeading.style('pointerEvents', 'none')
    speedHeading.text('SPEED')
    speedGroup.add(speedHeading)

    const speedRow = ui.create()!
    speedRow.style('width', '100%')
    speedRow.style('gap', '8px')
    speedGroup.add(speedRow)

    for (const value of ANIMATION_SPEEDS) {
        const text = ui.create()!
        text.style('fontFamily', 'ChangaOne')
        text.style('fontSize', '16px')
        text.style('pointerEvents', 'none')
        text.text(`${value}x`)
        const btn = createButton(speedRow, {
            height: '38px',
            radius: '9px',
            isActive: () => state().speed === value,
            onLook: (look) => text.style('color', look.color),
        })
        btn.node.style('flexGrow', '1')
        btn.node.style('flexBasis', '0px')
        btn.node.add(text)
        btn.node.on('click', () => setSpeed(value))
    }

    // Full-width pause / play button.
    const pauseIcon = ui.create()!
    pauseIcon.style('width', '16px')
    pauseIcon.style('height', '16px')
    pauseIcon.style('backgroundSize', '100% 100%')
    pauseIcon.style('pointerEvents', 'none')

    const pauseLabel = ui.create()!
    pauseLabel.style('fontFamily', 'ChangaOne')
    pauseLabel.style('fontSize', '17px')
    pauseLabel.style('pointerEvents', 'none')

    const pause = createButton(panel, {
        height: '42px',
        radius: '10px',
        isActive: () => state().paused,
        onLook: (look) => {
            const { paused } = state()
            pauseIcon.style('backgroundImage', paused ? 'play-dark' : 'pause')
            pauseLabel.style('color', look.color)
            pauseLabel.text(paused ? 'Play' : 'Pause')
        },
    })
    pause.node.style('width', '100%')
    pause.node.style('gap', '8px')
    pause.node.add(pauseIcon)
    pause.node.add(pauseLabel)
    pause.node.on('click', togglePause)

    // Starts closed until the user selects the model.
    world.setVisible(false)
    redraw()

    return {
        // Shows the state again, after index.ts changes it.
        refresh() {
            for (const refresh of refreshers) refresh()
            redraw()
        },
        // Opens the panel when the model is selected, and closes it, with no button lit, when not.
        setOpen(open: boolean) {
            if (!open) for (const btn of buttons) btn.reset()
            world.setVisible(open)
        },
    }
}
