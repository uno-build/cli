import { ResourcesUI, UI } from 'uno/ui'

// The UI of the game, drawn with @uno.build/ui in front of the scene, with the device and the
// context of the engine: a button for each action that main.ts gives.
export type UIOptions = {
    canvas: HTMLCanvasElement
    context: GPUCanvasContext
    device: GPUDevice
    // The label of each button and what it does.
    actions: Record<string, () => void>
}

let ui: UI | undefined

export async function init({ canvas, context, device, actions }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    const image = await fetch('assets/ChangaOne.png')
        .then((response) => response.blob())
        .then(createImageBitmap)
    resources.registerFont('ChangaOne', { image, data })
    ;({ ui } = await UI.create({ resources }))

    // The buttons go in a column at the bottom of the screen.
    const root = ui.root!
    root.style('flexDirection', 'column')
    root.style('justifyContent', 'flex-end')
    root.style('alignItems', 'center')
    root.style('gap', '12px')
    root.style('padding', '32px')
    for (const [label, action] of Object.entries(actions)) {
        const button = ui.create()!
        button.style('padding', '12px 24px')
        button.style('backgroundColor', '#E8613C')
        button.style('borderRadius', '12px')
        button.on('click', action)
        const text = ui.create()!
        text.text(label)
        text.style('fontFamily', 'ChangaOne')
        text.style('fontSize', '22px')
        text.style('color', '#FFFFFF')
        // So that the click reaches the button.
        text.style('pointerEvents', 'none')
        button.add(text)
        root.add(button)
    }

    function resize() {
        ui!.setViewport(canvas.clientWidth, canvas.clientHeight)
        ui!.setDevicePixelRatio(devicePixelRatio)
    }
    resize()
    window.addEventListener('resize', resize)
}

// Applies the changes to the UI and draws it over what the frame has drawn so far, so main.ts calls
// it last in each frame, once the scene is submitted.
export function update() {
    if (!ui) return
    ui.update()
    ui.draw()
}
