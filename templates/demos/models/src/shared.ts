import type { ResourcesUI, UI } from 'uno/ui'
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
// Where each model is, its display name and the animation it plays.
export const MODELS = {
    fox: { name: 'Fox', url: 'assets/fox.glb', animation: 'Walk' },
    michelle: { name: 'Michelle', url: MICHELLE_URL, animation: 'SambaDance' },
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
// The height of the buttons, and the width of the square one.
export const BUTTON_SIZE = '56px'
// The animation playback speeds offered in the world-space inspector panel.
export const ANIMATION_SPEEDS = [0.5, 1, 2] as const
// The look of the buttons: black at 80% at rest, opaque with a lit border with the pointer over
// them or pressed, like the outline of a model, and solid white with black text while active, like
// the lit label. The border is drawn over the background, so at rest it is clear: the background
// under it is already black at 80%, and a black one over it would be darker.
export const BUTTON_LOOKS = {
    rest: { background: '#000000CC', border: '2px solid #00000000', color: '#FFFFFF' },
    lit: { background: '#000000', border: `2px solid ${LIT}`, color: '#FFFFFF' },
    active: { background: LIT, border: `2px solid ${LIT}`, color: '#000000' },
}
// The label over the model: padding, arrow size and resting opacity.
export const LABEL_PADDING_X = 12
export const LABEL_PADDING_Y = 6
export const LABEL_ARROW = 10
// The arrow is a square turned 45°, as wide as its diagonal.
export const LABEL_DIAGONAL = LABEL_ARROW * Math.SQRT2
export const LABEL_OPACITY = 0.8

// A world-space UI surface mounted in the engine's 3D scene: ui draws into the texture of the plane,
// with the same API as the UI on the screen, so that the frameworks render into it too.
export type WorldUI = {
    ui: UI
    setVisible(visible: boolean): void
    // Moves the plane with this pointer, which just went down on it, until it goes up, and then
    // calls end: the point grabbed stays under the pointer, on a plane parallel to the camera.
    // Returns whether the pointer grabbed the plane.
    startDrag(
        pointer: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>,
        end: () => void,
    ): boolean
}

export type WorldUIOptions = {
    resources: ResourcesUI
    textureWidth: number
    textureHeight: number
    worldWidth: number
    worldHeight: number
}

// What src/main.ts gives to src/ui, the same whichever engine and UI the game has.
export type UIOptions = {
    canvas: HTMLCanvasElement
    // The UI draws with the context and the device of the engine.
    context: GPUCanvasContext
    device: GPUDevice
    // Optional factory provided by an engine that mounts a world-space UI plane in its 3D scene.
    createWorldUI?: (options: WorldUIOptions) => Promise<WorldUI>
}

// The events that the UI emits and the world listens to, with their payload.
export type UIEvents = {
    // Show a model in place of the one shown, loading it the first time.
    UI_SHOW: { model: Model }
    // Play this animation of the model shown.
    UI_ANIMATE: { animation: string }
    // Change the playback speed multiplier of the animation (for the model shown and the next).
    UI_SPEED: { speed: number }
    // Stop the animation of the model, or play it again; that of the model shown next too.
    UI_PAUSE: undefined
    UI_PLAY: undefined
    // Select or deselect the model shown, opening or closing its world-space inspector panel.
    UI_SELECT: { selected: boolean }
    // The pointer went over the label of the model, of this type, mouse, touch or pen, or out of
    // it, and it clicked it.
    UI_LABEL_OVER: { pointerType: string }
    UI_LABEL_OUT: undefined
    UI_LABEL_CLICK: undefined
}

// The events that the world emits and the UI listens to, with their payload.
export type WorldEvents = {
    // The model is in the scene, with the animations it has and the one playing, if any.
    WORLD_SHOWN: { model: Model; animations?: string[]; animation?: string }
    // The model could not be loaded, and the next UI_SHOW tries again.
    WORLD_SHOW_FAILED: { model: Model; error: unknown }
    // The model lit up, with the pointer over it or its label, or selected, or it is no longer lit.
    WORLD_LIT: { lit: boolean }
    // The model was selected by a click or tap on it or its label, or deselected.
    WORLD_SELECTED: { selected: boolean }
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
