// The height of the button.
export const BUTTON_SIZE = '56px'
// The look of the button: Uno brand purple at rest, lighter with the pointer over it or pressed.
export const BUTTON_LOOKS = {
    rest: { background: '#5340D9' },
    lit: { background: '#6A5AF0' },
}

// What src/main.ts gives to src/ui.ts, the same whichever UI the game has.
export type UIOptions = {
    canvas: HTMLCanvasElement
    // The UI draws with the context and the device of the game.
    context: GPUCanvasContext
    device: GPUDevice
    // Stops the cube, or turns it again, and returns whether it is stopped now.
    togglePause: () => boolean
}
