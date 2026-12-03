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
    // Shows a model in place of the one shown, loading it the first time: it resolves when the
    // model is in the scene, and rejects when it could not be loaded, so that it can be tried again.
    show: (model: Model) => Promise<void>
    // Stops the animation of the model, or plays it again; that of the model shown next too.
    setPaused: (paused: boolean) => void
}

// What src/main.ts gives to src/ui.ts in each frame: the model shown, and where its top is on the
// screen, in CSS pixels from the top left corner, or undefined while it is out of the view, and
// whether it is lit, with the pointer over it or selected, so that its label lights up too.
export type Frame = {
    model: Model
    top: { x: number; y: number } | undefined
    lit: boolean
}
