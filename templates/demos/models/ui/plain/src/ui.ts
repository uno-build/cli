import { ResourcesUI, UI } from 'uno/ui'
import { createHud, type Hud } from './hud'
import { BUTTON_LOOKS, BUTTON_SIZE, events, MODELS, type Model, type UIOptions } from './shared'

// The UI of the game, drawn with @uno.build/ui in front of the scene, in two layers:
// - a HUD without Yoga, a label with the name of the model that follows it on the screen, which
//   the world tells by events, and the frames per second at the top right;
// - over it, a row at the bottom laid out with Yoga, with a square button that pauses the animation
//   of the model and plays it again, and one that switches between the fox and Michelle.
let ui: UI | undefined
let hud: Hud | undefined

export async function init({ canvas, context, device }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf, which has the ASCII characters.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    resources.registerImage('play', { image: await loadImage('assets/play.png') })
    resources.registerImage('pause', { image: await loadImage('assets/pause.png') })
    ;({ ui } = await UI.create({ resources }))
    hud = await createHud(resources, canvas)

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
        node.style('height', BUTTON_SIZE)
        node.style('alignItems', 'center')
        node.style('justifyContent', 'center')
        node.style('borderRadius', '12px')
        row.add(node)
        // It lights up with the pointer over it, a mouse, or while pressed, also by a finger.
        let over = false
        let pressed = false
        const light = () => {
            const look = BUTTON_LOOKS[pressed || over ? 'lit' : 'rest']
            node.style('backgroundColor', look.background)
            node.style('border', look.border)
        }
        const updateLook = () => {
            light()
            ui!.update()
        }
        light()
        node.on('pointerover', () => ((over = true), updateLook()))
        node.on('pointerout', () => ((over = pressed = false), updateLook()))
        node.on('pointerdown', () => ((pressed = true), updateLook()))
        node.on('pointerup', () => ((pressed = false), updateLook()))
        node.on('pointercancel', () => ((over = pressed = false), updateLook()))
        return node
    }

    const pause = button()
    pause.style('width', BUTTON_SIZE)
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
        events.emit(paused ? 'UI_PAUSE' : 'UI_PLAY')
        icon.style('backgroundImage', paused ? 'play' : 'pause')
        ui!.update()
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
    const other = () => (shown === 'fox' ? 'michelle' : 'fox')
    label.text(`Load ${MODELS[other()].name}`)
    // Until the world emits WORLD_SHOWN or WORLD_SHOW_FAILED, the button does nothing.
    let loading = false
    load.on('click', () => {
        if (loading) return
        loading = true
        label.text('Loading...')
        ui!.update()
        events.emit('UI_SHOW', { model: other() })
    })
    events.on('WORLD_SHOWN', ({ model }) => {
        shown = model
        label.text(`Load ${MODELS[other()].name}`)
        loading = false
        ui!.update()
    })
    events.on('WORLD_SHOW_FAILED', ({ model, error }) => {
        console.error(`Could not load the ${model}:`, error)
        label.text(`Load ${MODELS[other()].name}`)
        loading = false
        ui!.update()
    })

    function resize() {
        for (const layer of [hud!.ui, ui!]) {
            layer.setViewport(canvas.clientWidth, canvas.clientHeight)
            layer.setDevicePixelRatio(devicePixelRatio)
            layer.update()
        }
    }
    resize()
    window.addEventListener('resize', resize)
}

// Draws the UI over what the frame has drawn so far, so main.ts calls it last in each frame, once
// the scene is submitted: the HUD first, and the buttons over it.
export function draw() {
    if (!ui || !hud) return
    hud.draw()
    ui.draw()
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
