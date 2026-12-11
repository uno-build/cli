import { ResourcesUI, UI } from 'uno/ui'
import { createHud, type Hud } from './hud'
import {
    ANIMATION_SPEEDS,
    BUTTON_LOOKS,
    BUTTON_SIZE,
    events,
    LIT,
    MODELS,
    type Model,
    type UIOptions,
    type WorldUI,
} from './shared'

// The UI of the game, drawn with @uno.build/ui in three layers:
// - a HUD without Yoga, a label with the name of the model that follows it on the screen, which
//   the world tells by events, and the frames per second at the top right;
// - over it, a Fox / Michelle model toggle at the bottom laid out with Yoga;
// - in 3D world space beside the model (when the engine supports it), an inspector panel that opens
//   when the model is selected, with an animation stepper, speed buttons, pause/play, and close.
let ui: UI | undefined
let hud: Hud | undefined

type Layer = Pick<UI, 'create' | 'update'>
type Node = NonNullable<ReturnType<UI['create']>>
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

export async function init({ canvas, context, device, createWorldUI }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf, which has the ASCII characters.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    for (const name of [
        'play-dark',
        'pause',
        'fox',
        'fox-dark',
        'michelle',
        'michelle-dark',
        'dots',
    ]) {
        resources.registerImage(name, { image: await loadImage(`assets/${name}.png`) })
    }
    ;({ ui } = await UI.create({ resources }))
    hud = await createHud(resources, canvas)

    // Shared state across the 2D controls and the 3D world-space inspector panel.
    let shown: Model = 'fox'
    let selected = false
    let loading: Model | undefined
    let animations: string[] = []
    let animation: string | undefined
    let paused = false
    let speed: number = 1

    const refreshers: Array<() => void> = []
    let redrawWorld: (() => void) | undefined

    function syncAll() {
        for (const refresh of refreshers) refresh()
        ui!.update()
        redrawWorld?.()
    }

    function stepAnimation(delta: -1 | 1) {
        if (animations.length < 2 || !animation) return
        const index = animations.indexOf(animation)
        const next = animations[(index + delta + animations.length) % animations.length]!
        animation = next
        events.emit('UI_ANIMATE', { animation: next })
        syncAll()
    }

    function togglePause() {
        paused = !paused
        events.emit(paused ? 'UI_PAUSE' : 'UI_PLAY')
        syncAll()
    }

    function setSpeed(next: number) {
        if (speed === next) return
        speed = next
        events.emit('UI_SPEED', { speed: next })
        syncAll()
    }

    function selectModel(model: Model) {
        if (loading) return
        if (shown === model) {
            events.emit('UI_SELECT', { selected: !selected })
            return
        }
        loading = model
        syncAll()
        events.emit('UI_SHOW', { model })
    }

    // Creates an interactive button in any layer (2D or world-space), updating its look on pointer
    // hover, press, and active state.
    function createButton(
        layer: Layer,
        parent: Node,
        {
            height = BUTTON_SIZE,
            radius = '12px',
            looks = BUTTON_LOOKS,
            isActive,
            onLook,
            onDirty,
        }: {
            height?: string
            radius?: string
            looks?: { rest: ButtonLook; lit: ButtonLook; active: ButtonLook }
            isActive?: () => boolean
            onLook?: (look: ButtonLook, active: boolean) => void
            onDirty: () => void
        },
    ): ButtonControl {
        const node = layer.create()!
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
            onDirty()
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
        return { node, refresh, reset }
    }

    // Creates a horizontal `< Animation >` stepper inside the given container.
    function createStepper(
        layer: Layer,
        parent: Node,
        {
            height,
            buttonSize,
            fontSize,
            background,
            border,
            onDirty,
        }: {
            height: string
            buttonSize: string
            fontSize: string
            background: string
            border?: string
            onDirty: () => void
        },
    ) {
        const bar = layer.create()!
        bar.style('width', '100%')
        bar.style('height', height)
        bar.style('padding', '4px')
        bar.style('gap', '6px')
        bar.style('alignItems', 'center')
        bar.style('borderRadius', '10px')
        bar.style('backgroundColor', background)
        if (border) bar.style('border', border)
        parent.add(bar)

        const controls: ButtonControl[] = []
        const makeArrow = (symbol: '<' | '>', delta: -1 | 1) => {
            const arrow = layer.create()!
            arrow.style('fontFamily', 'ChangaOne')
            arrow.style('fontSize', fontSize)
            arrow.style('pointerEvents', 'none')
            arrow.text(symbol)
            const btn = createButton(layer, bar, {
                height: buttonSize,
                radius: '7px',
                onLook: (look) => arrow.style('color', look.color),
                onDirty,
            })
            btn.node.style('width', buttonSize)
            btn.node.style('flexShrink', '0')
            btn.node.add(arrow)
            btn.node.on('click', () => stepAnimation(delta))
            controls.push(btn)
        }

        makeArrow('<', -1)

        const name = layer.create()!
        name.style('flexGrow', '1')
        name.style('textAlign', 'center')
        name.style('fontFamily', 'ChangaOne')
        name.style('fontSize', fontSize)
        name.style('color', '#FFFFFF')
        name.style('pointerEvents', 'none')
        name.text(animation ?? '')
        bar.add(name)

        makeArrow('>', 1)

        const sync = () => name.text(animation ?? '')
        refreshers.push(sync)
        return { bar, controls }
    }

    // === 2D screen-space controls ===
    const root = ui.root!
    root.style('flexDirection', 'column')
    root.style('justifyContent', 'flex-end')
    root.style('alignItems', 'center')
    root.style('padding', '32px')

    const dirty2D = () => ui!.update()

    // Segmented Fox / Michelle toggle with icons, up to 400px on desktop.
    const modelToggle = ui.create()!
    modelToggle.style('width', '100%')
    modelToggle.style('maxWidth', '400px')
    modelToggle.style('height', BUTTON_SIZE)
    modelToggle.style('padding', '4px')
    modelToggle.style('gap', '4px')
    modelToggle.style('borderRadius', '12px')
    modelToggle.style('backgroundColor', '#00000066')
    modelToggle.style('border', '1px solid #FFFFFF22')
    root.add(modelToggle)

    const toggleRestHidden = {
        background: '#00000000',
        border: '2px solid #00000000',
        color: '#FFFFFF88',
    }
    const toggleRestShown = {
        background: '#000000',
        border: '2px solid #00000000',
        color: '#FFFFFF',
    }
    for (const model of Object.keys(MODELS) as Model[]) {
        const icon = ui.create()!
        icon.style('width', '20px')
        icon.style('height', '20px')
        icon.style('backgroundSize', '100% 100%')
        icon.style('pointerEvents', 'none')

        const label = ui.create()!
        label.style('fontFamily', 'ChangaOne')
        label.style('fontSize', '18px')
        label.style('pointerEvents', 'none')

        const node = ui.create()!
        node.style('height', '100%')
        node.style('alignItems', 'center')
        node.style('justifyContent', 'center')
        node.style('borderRadius', '8px')
        node.style('flexGrow', '1')
        node.style('flexBasis', '0px')
        node.style('gap', '8px')
        modelToggle.add(node)
        node.add(icon)
        node.add(label)

        let over = false
        let pressed = false
        const refresh = () => {
            const isShown = shown === model
            const isSelected = isShown && selected
            const isLoading = loading === model
            const look = isSelected
                ? BUTTON_LOOKS.active
                : pressed || over
                  ? BUTTON_LOOKS.lit
                  : isShown
                    ? toggleRestShown
                    : toggleRestHidden
            node.style('backgroundColor', look.background)
            node.style('border', look.border)
            icon.style('display', isLoading ? 'none' : 'flex')
            icon.style('backgroundImage', isSelected ? `${model}-dark` : model)
            label.style('color', look.color)
            label.text(isLoading ? 'Loading...' : MODELS[model].name)
        }
        const updateLook = () => {
            refresh()
            dirty2D()
        }
        refresh()
        node.on('pointerover', () => ((over = true), updateLook()))
        node.on('pointerout', () => ((over = pressed = false), updateLook()))
        node.on('pointerdown', () => ((pressed = true), updateLook()))
        node.on('pointerup', () => ((pressed = false), updateLook()))
        node.on('pointercancel', () => ((over = pressed = false), updateLook()))
        node.on('click', () => selectModel(model))
        refreshers.push(refresh)
    }

    // === 3D world-space inspector panel (opened when the model is selected) ===
    let worldUi: WorldUI | undefined
    const worldButtons: ButtonControl[] = []
    if (createWorldUI) {
        worldUi = await createWorldUI({
            resources,
            textureWidth: WORLD_UI_WIDTH * WORLD_UI_DPR,
            textureHeight: WORLD_UI_HEIGHT * WORLD_UI_DPR,
            worldWidth: WORLD_WIDTH,
            worldHeight: WORLD_HEIGHT,
        })
        worldUi.setViewport(WORLD_UI_WIDTH, WORLD_UI_HEIGHT)
        worldUi.setDevicePixelRatio(WORLD_UI_DPR)

        const dirtyWorld = () => {
            worldUi!.update()
            worldUi!.draw()
        }
        redrawWorld = dirtyWorld

        const panel = worldUi.create()!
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
        worldUi.root!.add(panel)

        // Header: model title + close button (deselects the model). Dragging it, not the close
        // button in it, moves the panel like the title bar of a window, with its border lit.
        const header = worldUi.create()!
        header.style('width', '100%')
        header.style('alignItems', 'center')
        header.style('justifyContent', 'space-between')
        panel.add(header)
        const setBorder = (border: string) => {
            panel.style('border', border)
            dirtyWorld()
        }
        const dropped = () => setBorder(PANEL_BORDER)
        header.on('pointerdown', (event) => {
            if (event.target !== header) return
            const pointer = event.source_event as PointerEvent
            if (worldUi!.startDrag(pointer, dropped)) setBorder(PANEL_BORDER_DRAGGED)
        })

        const title = worldUi.create()!
        title.style('fontFamily', 'ChangaOne')
        title.style('fontSize', '20px')
        title.style('color', '#FFFFFF')
        title.style('pointerEvents', 'none')
        title.text(MODELS[shown].name.toUpperCase())
        header.add(title)
        refreshers.push(() => title.text(MODELS[shown].name.toUpperCase()))

        const closeText = worldUi.create()!
        closeText.style('fontFamily', 'ChangaOne')
        closeText.style('fontSize', '15px')
        closeText.style('pointerEvents', 'none')
        closeText.text('X')
        const closeBtn = createButton(worldUi, header, {
            height: '28px',
            radius: '7px',
            looks: {
                rest: BUTTON_LOOKS.rest,
                lit: BUTTON_LOOKS.active,
                active: BUTTON_LOOKS.active,
            },
            onLook: (look) => closeText.style('color', look.color),
            onDirty: dirtyWorld,
        })
        closeBtn.node.style('width', '28px')
        closeBtn.node.add(closeText)
        closeBtn.node.on('click', () => events.emit('UI_SELECT', { selected: false }))
        worldButtons.push(closeBtn)

        const divider = worldUi.create()!
        divider.style('width', '100%')
        divider.style('height', '1px')
        divider.style('backgroundColor', '#FFFFFF20')
        panel.add(divider)

        // Animation stepper section.
        const animGroup = worldUi.create()!
        animGroup.style('width', '100%')
        animGroup.style('flexDirection', 'column')
        animGroup.style('gap', '6px')
        panel.add(animGroup)

        const animHeading = worldUi.create()!
        animHeading.style('fontFamily', 'ChangaOne')
        animHeading.style('fontSize', '12px')
        animHeading.style('color', '#FFFFFF88')
        animHeading.style('pointerEvents', 'none')
        animHeading.text('ANIMATION')
        animGroup.add(animHeading)

        const worldStepper = createStepper(worldUi, animGroup, {
            height: '44px',
            buttonSize: '36px',
            fontSize: '17px',
            background: '#FFFFFF1F',
            onDirty: dirtyWorld,
        })
        worldButtons.push(...worldStepper.controls)

        // Speed selector section.
        const speedGroup = worldUi.create()!
        speedGroup.style('width', '100%')
        speedGroup.style('flexDirection', 'column')
        speedGroup.style('gap', '6px')
        panel.add(speedGroup)

        const speedHeading = worldUi.create()!
        speedHeading.style('fontFamily', 'ChangaOne')
        speedHeading.style('fontSize', '12px')
        speedHeading.style('color', '#FFFFFF88')
        speedHeading.style('pointerEvents', 'none')
        speedHeading.text('SPEED')
        speedGroup.add(speedHeading)

        const speedRow = worldUi.create()!
        speedRow.style('width', '100%')
        speedRow.style('gap', '8px')
        speedGroup.add(speedRow)

        for (const value of ANIMATION_SPEEDS) {
            const text = worldUi.create()!
            text.style('fontFamily', 'ChangaOne')
            text.style('fontSize', '16px')
            text.style('pointerEvents', 'none')
            text.text(`${value}x`)
            const btn = createButton(worldUi, speedRow, {
                height: '38px',
                radius: '9px',
                isActive: () => speed === value,
                onLook: (look) => text.style('color', look.color),
                onDirty: dirtyWorld,
            })
            btn.node.style('flexGrow', '1')
            btn.node.style('flexBasis', '0px')
            btn.node.add(text)
            btn.node.on('click', () => setSpeed(value))
            worldButtons.push(btn)
        }

        // Full-width pause / play button synced with the 2D pause button.
        const worldPauseIcon = worldUi.create()!
        worldPauseIcon.style('width', '16px')
        worldPauseIcon.style('height', '16px')
        worldPauseIcon.style('backgroundSize', '100% 100%')
        worldPauseIcon.style('pointerEvents', 'none')

        const worldPauseLabel = worldUi.create()!
        worldPauseLabel.style('fontFamily', 'ChangaOne')
        worldPauseLabel.style('fontSize', '17px')
        worldPauseLabel.style('pointerEvents', 'none')

        const worldPause = createButton(worldUi, panel, {
            height: '42px',
            radius: '10px',
            isActive: () => paused,
            onLook: (look) => {
                worldPauseIcon.style('backgroundImage', paused ? 'play-dark' : 'pause')
                worldPauseLabel.style('color', look.color)
                worldPauseLabel.text(paused ? 'Play' : 'Pause')
            },
            onDirty: dirtyWorld,
        })
        worldPause.node.style('width', '100%')
        worldPause.node.style('gap', '8px')
        worldPause.node.add(worldPauseIcon)
        worldPause.node.add(worldPauseLabel)
        worldPause.node.on('click', togglePause)
        worldButtons.push(worldPause)

        // Starts closed until the user selects the model.
        worldUi.setVisible(false)
        dirtyWorld()
    }

    events.on('WORLD_SHOWN', ({ model, animations: nextAnimations, animation: nextAnimation }) => {
        shown = model
        loading = undefined
        animations = nextAnimations ?? []
        animation = nextAnimation ?? animations[0]
        syncAll()
    })
    events.on('WORLD_SHOW_FAILED', ({ model, error }) => {
        console.error(`Could not load the ${model}:`, error)
        loading = undefined
        syncAll()
    })
    events.on('WORLD_SELECTED', ({ selected: next }) => {
        selected = next
        if (worldUi) {
            if (!selected) {
                for (const btn of worldButtons) btn.reset()
                worldUi.setVisible(false)
            } else {
                worldUi.setVisible(true)
            }
        }
        syncAll()
    })

    function resize() {
        for (const layer of [hud!.ui, ui!]) {
            layer.setViewport(canvas.clientWidth, canvas.clientHeight)
            layer.setDevicePixelRatio(devicePixelRatio)
            layer.update()
        }
    }
    resize()
    window.addEventListener('resize', resize)
    syncAll()
}

// Draws the UI over what the frame has drawn so far, so main.ts calls it last in each frame, once
// the scene is submitted: the HUD first, and the buttons over it.
export function draw() {
    if (!ui || !hud) return
    hud.draw()
    ui.draw()
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
