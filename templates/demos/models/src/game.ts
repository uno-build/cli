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

// The events of the game, with their payload: the UI emits the first ones and the engine listens to
// them, and the engine emits the last ones and the UI listens to them.
export type GameEvents = {
    // Show a model in place of the one shown, loading it the first time.
    show: { model: Model }
    // Stop the animation of the model, or play it again; that of the model shown next too.
    pause: undefined
    play: undefined
    // The pointer went over the label of the model, of this type, mouse, touch or pen, or out of
    // it, and it clicked it.
    labelOver: { pointerType: string }
    labelOut: undefined
    labelClick: undefined
    // The model is in the scene.
    shown: { model: Model }
    // The model could not be loaded, and the next show tries again.
    showFailed: { model: Model; error: unknown }
}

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
