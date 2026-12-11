import { ResourcesUI, UI } from 'uno/ui'
import { BUTTON_LOOKS, BUTTON_SIZE, type UIOptions } from '../shared'

// The UI of the game, drawn with @uno.build/ui in front of the cube, in two layers:
// - a HUD without Yoga, with the frames per second at the top right;
// - over it, a button at the bottom laid out with Yoga that stops the cube and turns it again.
let ui: UI | undefined
let hud: Hud | undefined

export async function init({ canvas, context, device, togglePause }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    ;({ ui } = await UI.create({ resources }))
    hud = await createHud(resources)

    const root = ui.root!
    root.style('flexDirection', 'column')
    root.style('justifyContent', 'flex-end')
    root.style('alignItems', 'center')
    root.style('padding', '32px')

    // The whole width of the screen, up to 400px on desktop.
    const button = ui.create()!
    button.style('width', '100%')
    button.style('maxWidth', '400px')
    button.style('height', BUTTON_SIZE)
    button.style('alignItems', 'center')
    button.style('justifyContent', 'center')
    button.style('borderRadius', '12px')
    // It lights up with the pointer over it, a mouse, or while pressed, also by a finger.
    let over = false
    let pressed = false
    const light = () => {
        button.style('backgroundColor', BUTTON_LOOKS[pressed || over ? 'lit' : 'rest'].background)
    }
    const updateLook = () => {
        light()
        ui!.update()
    }
    light()
    button.on('pointerover', () => ((over = true), updateLook()))
    button.on('pointerout', () => ((over = pressed = false), updateLook()))
    button.on('pointerdown', () => ((pressed = true), updateLook()))
    button.on('pointerup', () => ((pressed = false), updateLook()))
    button.on('pointercancel', () => ((over = pressed = false), updateLook()))

    const label = ui.create()!
    label.text('Pause')
    label.style('fontFamily', 'ChangaOne')
    label.style('fontSize', '22px')
    label.style('color', '#FFFFFF')
    // So that the click reaches the button.
    label.style('pointerEvents', 'none')
    button.add(label)
    root.add(button)

    button.on('click', () => {
        label.text(togglePause() ? 'Resume' : 'Pause')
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
// the cube is submitted: the HUD first, and the button over it.
export function draw() {
    if (!ui || !hud) return
    hud.draw()
    ui.draw()
}

type Hud = Awaited<ReturnType<typeof createHud>>

async function createHud(resources: ResourcesUI) {
    const { ui } = await UI.create({ resources, yoga: false })
    // The frames per second, counted over half a second, at the top right.
    const fps = ui.create()!
    fps.style('fontFamily', 'ChangaOne')
    fps.style('fontSize', '16px')
    fps.style('color', '#FFFFFF')
    fps.style('top', '16px')
    fps.style('right', '16px')
    fps.text('0 FPS')
    ui.root!.add(fps)

    let frames = 0
    let since = performance.now()
    function count() {
        frames++
        const now = performance.now()
        if (now - since < 500) return
        fps.text(`${Math.round((frames * 1000) / (now - since))} FPS`)
        ui.update()
        frames = 0
        since = now
    }

    function draw() {
        count()
        ui.draw()
    }
    return { ui, draw }
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
