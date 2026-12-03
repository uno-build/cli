// What src/main.ts gives to src/ui.ts, the same whichever engine and UI the game has.
export type UIOptions = {
    canvas: HTMLCanvasElement
    // The UI draws with the context and the device of the engine.
    context: GPUCanvasContext
    device: GPUDevice
    // Loads the dancer next to the fox, once: it resolves when the dancer is in the scene, and
    // rejects when it could not be loaded, so that it can be tried again.
    loadDancer: () => Promise<void>
}
