// The models that the game shows, one at a time: the fox at first, and the dancer.
export type Model = 'fox' | 'dancer'

// The color of the model and its label while lit, with the pointer over it or selected.
export const LIT = '#FFFFFF'

// What src/main.ts gives to src/ui.ts, the same whichever engine and UI the game has.
export type UIOptions = {
    canvas: HTMLCanvasElement
    // The UI draws with the context and the device of the engine.
    context: GPUCanvasContext
    device: GPUDevice
    // The events between the UI and the engine, both ways.
    events: Emitter<GameEvents>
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

// An event emitter typed by its events: on() listens to one, off() stops listening, and emit()
// calls its listeners at once, in the order they were added, with the payload if it has one.
export class Emitter<Events extends Record<string, unknown>> {
    private listeners = new Map<keyof Events, Set<(payload: never) => void>>()

    on<K extends keyof Events>(type: K, listener: (payload: Events[K]) => void) {
        let listeners = this.listeners.get(type)
        if (!listeners) this.listeners.set(type, (listeners = new Set()))
        listeners.add(listener)
    }

    off<K extends keyof Events>(type: K, listener: (payload: Events[K]) => void) {
        this.listeners.get(type)?.delete(listener)
    }

    emit<K extends keyof Events>(
        type: K,
        ...[payload]: Events[K] extends undefined ? [] : [payload: Events[K]]
    ) {
        for (const listener of [...(this.listeners.get(type) ?? [])])
            (listener as (payload: Events[K] | undefined) => void)(payload)
    }
}

// What src/main.ts gives to src/ui.ts in each frame: the model shown, and where its top is on the
// screen, in CSS pixels from the top left corner, or undefined while it is out of the view, and
// whether it is lit, with the pointer over it or selected, so that its label lights up too.
export type Frame = {
    model: Model
    top: { x: number; y: number } | undefined
    lit: boolean
}
