import { ResourcesUI, UI } from 'uno/ui'
import type { Model, UIOptions } from './game'

// The UI of the game, drawn with @uno.build/ui in front of the scene: a row at the bottom with a
// square button that pauses the animation of the model and plays it again, and one that switches between the fox
// and the dancer.
let ui: UI | undefined

const NAMES: Record<Model, string> = { fox: 'Fox', dancer: 'Dancer' }
// The height of the buttons, and the width of the square one.
const SIZE = '56px'
// The background of the buttons: at rest, and opaque with the pointer over them or pressed.
const COLORS = { rest: '#00000080', hover: '#000000', pressed: '#000000' }

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}

export async function init({ canvas, context, device, show, setPaused }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf, which has the ASCII characters.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    resources.registerImage('play', { image: await loadImage('assets/play.png') })
    resources.registerImage('pause', { image: await loadImage('assets/pause.png') })
    ;({ ui } = await UI.create({ resources }))

    const root = ui.root!
    root.style('flexDirection', 'column')
    root.style('justifyContent', 'flex-end')
    root.style('alignItems', 'center')
    root.style('padding', '32px')

    // The whole width of the screen, up to 400px on desktop.
    const row = ui.create()!
    row.style('width', '100%')
    row.style('maxWidth', '400px')
    row.style('gap', '12px')
    root.add(row)

    function button() {
        const node = ui!.create()!
        node.style('height', SIZE)
        node.style('alignItems', 'center')
        node.style('justifyContent', 'center')
        node.style('backgroundColor', COLORS.rest)
        node.style('border', '2px solid #000000')
        node.style('borderRadius', '12px')
        row.add(node)
        // Turns opaque with the pointer over it, a mouse, or while pressed, also by a finger.
        let over = false
        let pressed = false
        const light = () =>
            node.style('backgroundColor', COLORS[pressed ? 'pressed' : over ? 'hover' : 'rest'])
        node.on('pointerover', () => ((over = true), light()))
        node.on('pointerout', () => ((over = pressed = false), light()))
        node.on('pointerdown', () => ((pressed = true), light()))
        node.on('pointerup', () => ((pressed = false), light()))
        node.on('pointercancel', () => ((over = pressed = false), light()))
        return node
    }

    const pause = button()
    pause.style('width', SIZE)
    pause.style('flexShrink', '0')
    const icon = ui.create()!
    icon.style('width', '28px')
    icon.style('height', '28px')
    icon.style('backgroundImage', 'pause')
    icon.style('backgroundSize', '100% 100%')
    // So that the click reaches the button.
    icon.style('pointerEvents', 'none')
    pause.add(icon)
    let paused = false
    pause.on('click', () => {
        paused = !paused
        setPaused(paused)
        icon.style('backgroundImage', paused ? 'play' : 'pause')
    })

    const load = button()
    load.style('flexGrow', '1')
    const label = ui.create()!
    label.style('fontFamily', 'ChangaOne')
    label.style('fontSize', '22px')
    label.style('color', '#FFFFFF')
    label.style('pointerEvents', 'none')
    load.add(label)

    // The game starts with the fox, and the button loads the other model.
    let shown: Model = 'fox'
    const other = () => (shown === 'fox' ? 'dancer' : 'fox')
    label.text(`Load ${NAMES[other()]}`)
    let loading = false
    load.on('click', async () => {
        if (loading) return
        loading = true
        label.text('Loading...')
        try {
            await show(other())
            shown = other()
        } catch (error) {
            console.error(`Could not load the ${other()}:`, error)
        } finally {
            label.text(`Load ${NAMES[other()]}`)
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
