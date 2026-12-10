import { ResourcesUI, UI } from 'uno/ui'
import { registerRootComponent } from 'uno/ui/vue'
import Controls from './Controls.vue'
import type { UIOptions } from './shared'

// The UI of the game, drawn with @uno.build/ui and Vue in front of the cube, in two layers:
// - a HUD without Yoga, with the frames per second at the top right;
// - over it, a button at the bottom laid out with Yoga and Vue that stops the cube and turns it
//   again.
let ui: UI | undefined
let hud: Hud | undefined

export async function init({ canvas, context, device, togglePause }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    ;({ ui } = await UI.create({ resources }))
    hud = await createHud(resources)
    registerRootComponent(Controls, { ui }).mount({ togglePause })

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
// it last in each frame, once the cube is submitted: the HUD first, and the button over it.
export function update() {
    if (!ui || !hud) return
    hud.update()
    ui.update()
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
        frames = 0
        since = now
    }

    function update() {
        count()
        ui.update()
        ui.draw()
    }
    return { ui, update }
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
