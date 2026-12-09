import * as engine from './engine'
import * as ui from './ui'

// The main entry point of the application. It initializes the engine and UI, shows the first
// model, and starts the rendering loop.
const { canvas, context, device } = await engine.init()

// The UI starts before the fox is shown, so that it hears WORLD_SHOWN.
await ui.init({ canvas, context, device })
await engine.start()

// Each frame updates the engine, renders the scene, and draws the UI over it, last. The UI hears
// of what changed by events, and draws in each frame because the scene is drawn again under it.
let lastTime: number | undefined
function frame(time: number) {
    const delta = lastTime !== undefined ? (time - lastTime) / 1000 : 0
    lastTime = time
    engine.update(delta)
    engine.render()
    ui.update()
    requestAnimationFrame(frame)
}

requestAnimationFrame(frame)
