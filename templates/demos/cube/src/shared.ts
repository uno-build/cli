// What src/main.ts gives to src/ui.ts, the same whichever UI the game has.
export type UIOptions = {
    canvas: HTMLCanvasElement
    // The UI draws with the context and the device of the game.
    context: GPUCanvasContext
    device: GPUDevice
    // Stops the cube, or turns it again, and returns whether it is stopped now.
    togglePause: () => boolean
}
