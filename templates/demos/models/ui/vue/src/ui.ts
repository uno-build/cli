import { ResourcesUI, UI } from 'uno/ui'
import { registerRootComponent } from 'uno/ui/vue'
import Controls from './Controls.vue'
import { createHud, type Hud } from './hud'
import type { UIOptions } from './shared'

// The UI of the game, drawn with @uno.build/ui and Vue in front of the scene, in two layers:
// - a HUD without Yoga, a label with the name of the model that follows it on the screen, which
//   the world tells by events, and the frames per second at the top right;
// - over it, a row at the bottom laid out with Yoga and Vue, with a square button that pauses
//   the animation of the model and plays it again, and one that switches between the fox and Michelle.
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
    registerRootComponent(Controls, { ui }).mount({})

    function resize() {
        for (const layer of [hud!.ui, ui!]) {
            layer.setViewport(canvas.clientWidth, canvas.clientHeight)
            layer.setDevicePixelRatio(devicePixelRatio)
        }
    }
    resize()
    window.addEventListener('resize', resize)
}

// Applies the changes to the UI and draws it over what the frame has drawn so far, so main.ts calls
// it last in each frame, once the scene is submitted: the HUD first, and the buttons over it.
export function update() {
    if (!ui || !hud) return
    hud.update()
    ui.update()
    ui.draw()
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
