// The models that the game shows, one at a time: the fox at first, and the dancer.
export type Model = 'fox' | 'dancer'

// What src/main.ts gives to src/ui.ts, the same whichever engine and UI the game has.
export type UIOptions = {
    canvas: HTMLCanvasElement
    // The UI draws with the context and the device of the engine.
    context: GPUCanvasContext
    device: GPUDevice
    // Shows a model in place of the one shown, loading it the first time: it resolves when the
    // model is in the scene, and rejects when it could not be loaded, so that it can be tried again.
    show: (model: Model) => Promise<void>
    // Stops the model, its animation and its turn, or plays it again; the model shown next too.
    setPaused: (paused: boolean) => void
}
