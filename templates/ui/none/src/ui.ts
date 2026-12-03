// The game has no UI (uno create --ui none), so these do nothing. uno create --ui plain makes one
// with @uno.build/ui, a button for each action.
export type UIOptions = {
    canvas: HTMLCanvasElement
    // WebGPU types come with @uno.build/ui, which this project does not have.
    context: unknown
    device: unknown
    // The label of each button and what it does.
    actions: Record<string, () => void>
}

export async function init(_options: UIOptions) {}

export function update() {}
