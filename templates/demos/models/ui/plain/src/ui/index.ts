import { ResourcesUI } from 'uno/ui'
import { events, type Model, type UIOptions } from '../shared'
import { createHud, type Hud } from './hud'
import { createScreen, type Screen } from './screen'
import { createWorldPanel, type WorldPanel } from './world'

// The UI of the game, drawn with @uno.build/ui in three layers, created here with the state they
// share:
// - hud.ts: a HUD without Yoga, a label with the name of the model that follows it on the screen,
//   which the world tells by events, and the frames per second at the top right;
// - screen.ts: over it, a Fox / Michelle model toggle at the bottom laid out with Yoga;
// - world.ts: in 3D world space beside the model (when the engine supports it), an inspector panel
//   that opens when the model is selected, with an animation stepper, speed buttons, pause/play,
//   and close.
let hud: Hud | undefined
let screen: Screen | undefined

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
    hud = await createHud(resources, canvas)

    // Shared state across the 2D controls and the 3D world-space inspector panel.
    let shown: Model = 'fox'
    let selected = false
    let loading: Model | undefined
    let animations: string[] = []
    let animation: string | undefined
    let paused = false
    let speed: number = 1

    let worldPanel: WorldPanel | undefined

    function syncAll() {
        screen!.refresh()
        worldPanel?.refresh()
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

    screen = await createScreen(resources, {
        state: () => ({ shown, selected, loading }),
        selectModel,
    })
    if (createWorldUI) {
        worldPanel = await createWorldPanel(createWorldUI, resources, {
            state: () => ({ shown, animation, speed, paused }),
            stepAnimation,
            togglePause,
            setSpeed,
        })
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
        worldPanel?.setOpen(selected)
        syncAll()
    })

    function resize() {
        for (const layer of [hud!.ui, screen!.ui]) {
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
    if (!hud || !screen) return
    hud.draw()
    screen.ui.draw()
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
