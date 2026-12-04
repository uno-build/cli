import { EventEmitter } from 'uno/ui/events'

// The fox from assets, or Michelle from the network, one at a time.
// Fox: a Khronos glTF sample asset. Model by PixelMannen (CC0), rigging and animation by tomkranis,
// and glTF conversion by @AsoboStudio and @scurest (both CC BY 4.0), credited in
// assets/fox.LICENSE.md.
// Michelle is a Mixamo character that three.js hosts for its examples. It is not licensed for
// redistribution, so the game only loads it from there: replace it with a model of your own before
// shipping.
const MICHELLE_URL =
    'https://raw.githubusercontent.com/mrdoob/three.js/r187/examples/models/gltf/Michelle.glb'
// Where each model is and the animation it plays.
export const MODELS = {
    fox: { url: 'assets/fox.glb', animation: 'Walk' },
    michelle: { url: MICHELLE_URL, animation: 'SambaDance' },
}

// The models that the game shows, one at a time: the fox at first, and Michelle.
export type Model = keyof typeof MODELS

// The longest side of the box around a model, in the units of the scene.
export const MODEL_SIZE = 1.5
// How far over the top of the model the point of its label is, in the units of the scene.
export const LABEL_GAP = 0.1
// The color of the model and its label while lit, with the pointer over it or selected.
export const LIT = '#FFFFFF'
// The width of the outline of a lit model, in CSS pixels.
export const OUTLINE_WIDTH = 2
// How far the pointer can move between going down and up, in CSS pixels, for a click: farther, it
// is a drag that turns the camera.
export const CLICK_DISTANCE = 5

// What src/main.ts gives to src/ui.ts, the same whichever engine and UI the game has.
export type UIOptions = {
    canvas: HTMLCanvasElement
    // The UI draws with the context and the device of the engine.
    context: GPUCanvasContext
    device: GPUDevice
}

// The events that the UI emits and the world listens to, with their payload.
export type UIEvents = {
    // Show a model in place of the one shown, loading it the first time.
    UI_SHOW: { model: Model }
    // Stop the animation of the model, or play it again; that of the model shown next too.
    UI_PAUSE: undefined
    UI_PLAY: undefined
    // The pointer went over the label of the model, of this type, mouse, touch or pen, or out of
    // it, and it clicked it.
    UI_LABEL_OVER: { pointerType: string }
    UI_LABEL_OUT: undefined
    UI_LABEL_CLICK: undefined
}

// The events that the world emits and the UI listens to, with their payload.
export type WorldEvents = {
    // The model is in the scene.
    WORLD_SHOWN: { model: Model }
    // The model could not be loaded, and the next UI_SHOW tries again.
    WORLD_SHOW_FAILED: { model: Model; error: unknown }
    // The model lit up, with the pointer over it or its label, or selected, or it is no longer lit.
    WORLD_LIT: { lit: boolean }
    // The label of the model moved on the screen, when the camera moved, the canvas resized or
    // another model is shown: top is the top of the model, where the point of the label goes, in
    // CSS pixels from the top left corner, or undefined while it is out of the view.
    WORLD_LABEL_MOVED: { top: { x: number; y: number } | undefined }
}

export type GameEvents = UIEvents & WorldEvents

// The events between the UI and the engine, both ways: on() listens to one and returns how to stop,
// off() stops listening, and emit() calls its listeners at once, with the payload if it has one.
export const events = new EventEmitter<GameEvents>()

// Loads each model with load the first time it is asked for, and again only when that failed, so
// that it can be tried again.
export function cached<T>(load: (model: Model) => Promise<T>) {
    const loaded: Partial<Record<Model, Promise<T>>> = {}
    return (model: Model) =>
        (loaded[model] ??= load(model).catch((error) => {
            delete loaded[model]
            throw error
        }))
}

// Whether the model is lit: while the mouse is over it or its label, and once a click or a tap on
// either selects it, until another one. A finger has no hover, and a drag that turns the camera is
// not a click. Another model shown starts unlit. hits tells whether the pointer at these CSS pixels
// of the canvas is on the model, which only the engine knows; update() emits WORLD_LIT when it
// lights up or is no longer lit, once a frame at most.
export function createSelection(
    canvas: HTMLCanvasElement,
    hits: (x: number, y: number) => boolean,
) {
    let hovered = false
    let selected = false
    // The type of the pointer over the label of the model, if any.
    let label: string | undefined
    let lit = false

    events.on('WORLD_SHOWN', () => (hovered = selected = false))
    events.on('UI_LABEL_OVER', ({ pointerType }) => (label = pointerType))
    events.on('UI_LABEL_OUT', () => (label = undefined))
    events.on('UI_LABEL_CLICK', () => (selected = !selected))

    canvas.addEventListener('pointermove', (event: PointerEvent) => {
        if (event.pointerType !== 'mouse') return
        hovered = hits(event.offsetX, event.offsetY)
    })
    canvas.addEventListener('pointerleave', () => {
        hovered = false
    })
    let down: { x: number; y: number } | undefined
    canvas.addEventListener('pointerdown', (event: PointerEvent) => {
        down = { x: event.offsetX, y: event.offsetY }
    })
    canvas.addEventListener('pointerup', (event: PointerEvent) => {
        if (!down) return
        const moved = Math.hypot(event.offsetX - down.x, event.offsetY - down.y)
        down = undefined
        // A click on the label is not one on the model behind it too. The UI listens to the canvas
        // after this, made before ui.init(), so it tells that the pointer is over the label before
        // the pointerup: on the pointermove before it with a mouse, and on the pointerdown with a
        // finger, and that it is out after it.
        if (label) return
        if (moved < CLICK_DISTANCE && hits(event.offsetX, event.offsetY)) selected = !selected
    })

    return {
        // Whether the model is lit, as WORLD_LIT last said.
        get lit() {
            return lit
        },
        update() {
            const next = hovered || selected || label === 'mouse'
            if (next === lit) return
            lit = next
            events.emit('WORLD_LIT', { lit })
        },
    }
}
