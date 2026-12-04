import { EventEmitter } from 'uno/ui/events'

// The models that the game shows, one at a time: the fox at first, and Michelle.
export type Model = 'fox' | 'michelle'

// The color of the model and its label while lit, with the pointer over it or selected.
export const LIT = '#FFFFFF'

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
}

export type GameEvents = UIEvents & WorldEvents

// The events between the UI and the engine, both ways: on() listens to one and returns how to stop,
// off() stops listening, and emit() calls its listeners at once, with the payload if it has one.
export const events = new EventEmitter<GameEvents>()

// What src/main.ts gives to src/ui.ts in each frame: the model shown, and where its top is on the
// screen, in CSS pixels from the top left corner, or undefined while it is out of the view, and
// whether it is lit, with the pointer over it or selected, so that its label lights up too.
export type Frame = {
    model: Model
    top: { x: number; y: number } | undefined
    lit: boolean
}
