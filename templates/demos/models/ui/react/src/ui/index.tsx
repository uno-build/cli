import { useSyncExternalStore } from 'react'
import { ResourcesUI, UI } from 'uno/ui'
import { registerRootComponent } from 'uno/ui/react'
import { events, type Model, type UIOptions } from '../shared'
import { createHud, type Hud } from './hud'
import { Controls } from './screen'
import { createWorldPanel } from './world'

// The UI of the game, drawn with @uno.build/ui in three layers, created here with the state they
// share:
// - hud.ts: a HUD without Yoga, a label with the name of the model that follows it on the screen,
//   which the world tells by events, and the frames per second at the top right;
// - screen.tsx: over it, a Fox / Michelle model toggle at the bottom laid out with Yoga and React;
// - world.tsx: in 3D world space beside the model (when the engine supports it), an inspector panel
//   that opens when the model is selected, with an animation stepper, speed buttons, pause/play,
//   and close.
let hud: Hud | undefined
let ui: UI | undefined

export type State = {
    shown: Model
    selected: boolean
    // Until the world emits WORLD_SHOWN or WORLD_SHOW_FAILED, the model that is loading.
    loading: Model | undefined
    animations: string[]
    animation: string | undefined
    paused: boolean
    speed: number
}

export type Store = ReturnType<typeof createStore>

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
    const store = createStore()
    registerRootComponent(Controls, { ui }).mount({ store })
    if (createWorldUI) await createWorldPanel(createWorldUI, resources, store)

    function resize() {
        for (const layer of [hud!.ui, ui!]) {
            layer.setViewport(canvas.clientWidth, canvas.clientHeight)
            layer.setDevicePixelRatio(devicePixelRatio)
            layer.update()
        }
    }
    resize()
    window.addEventListener('resize', resize)
}

// Draws the UI over what the frame has drawn so far, so main.ts calls it last in each frame, once
// the scene is submitted: the HUD first, and the buttons over it.
export function draw() {
    if (!hud || !ui) return
    hud.draw()
    ui.draw()
}

// The state that the screen and the world-space panel share, each one a React root of its own:
// use() reads it in a component, which renders again when it changes, and the actions change it
// and tell the world.
function createStore() {
    // The game starts with the fox.
    let state: State = {
        shown: 'fox',
        selected: false,
        loading: undefined,
        animations: [],
        animation: undefined,
        paused: false,
        speed: 1,
    }
    const listeners = new Set<() => void>()
    function set(changes: Partial<State>) {
        state = { ...state, ...changes }
        for (const listener of listeners) listener()
    }
    function subscribe(listener: () => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
    }

    events.on('WORLD_SHOWN', ({ model, animations = [], animation }) => {
        set({ shown: model, loading: undefined, animations, animation: animation ?? animations[0] })
    })
    events.on('WORLD_SHOW_FAILED', ({ model, error }) => {
        console.error(`Could not load the ${model}:`, error)
        set({ loading: undefined })
    })
    events.on('WORLD_SELECTED', ({ selected }) => set({ selected }))

    return {
        use: () => useSyncExternalStore(subscribe, () => state),
        // Shows the model, or selects the one shown or deselects it.
        selectModel(model: Model) {
            if (state.loading) return
            if (state.shown === model) {
                events.emit('UI_SELECT', { selected: !state.selected })
                return
            }
            set({ loading: model })
            events.emit('UI_SHOW', { model })
        },
        stepAnimation(delta: -1 | 1) {
            const { animations, animation } = state
            if (animations.length < 2 || !animation) return
            const index = animations.indexOf(animation)
            const next = animations[(index + delta + animations.length) % animations.length]!
            set({ animation: next })
            events.emit('UI_ANIMATE', { animation: next })
        },
        togglePause() {
            const paused = !state.paused
            set({ paused })
            events.emit(paused ? 'UI_PAUSE' : 'UI_PLAY')
        },
        setSpeed(speed: number) {
            if (state.speed === speed) return
            set({ speed })
            events.emit('UI_SPEED', { speed })
        },
    }
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
