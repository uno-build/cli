import { ResourcesUI, UI } from 'uno/ui'
import type { UIOptions } from './game'

// The UI of the game, drawn with @uno.build/ui in front of the scene: a button at the bottom that
// loads the dancer.
let ui: UI | undefined

export async function init({ canvas, context, device, loadDancer }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    const image = await fetch('assets/ChangaOne.png')
        .then((response) => response.blob())
        .then(createImageBitmap)
    resources.registerFont('ChangaOne', { image, data })
    ;({ ui } = await UI.create({ resources }))

    const root = ui.root!
    root.style('flexDirection', 'column')
    root.style('justifyContent', 'flex-end')
    root.style('alignItems', 'center')
    root.style('padding', '32px')

    const button = ui.create()!
    button.style('padding', '12px 24px')
    button.style('backgroundColor', '#E8613C')
    button.style('borderRadius', '12px')
    const label = ui.create()!
    label.text('Load Dancer')
    label.style('fontFamily', 'ChangaOne')
    label.style('fontSize', '22px')
    label.style('color', '#FFFFFF')
    // So that the click reaches the button.
    label.style('pointerEvents', 'none')
    button.add(label)
    root.add(button)

    let loading = false
    button.on('click', async () => {
        if (loading) return
        loading = true
        label.text('Loading…')
        try {
            await loadDancer()
            // The dancer is in the scene, so the button has nothing left to do.
            button.style('display', 'none')
        } catch (error) {
            console.error('Could not load the dancer:', error)
            label.text('Load Dancer')
        } finally {
            loading = false
        }
    })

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
