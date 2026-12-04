import * as THREE from 'three/webgpu'
import * as ui from './ui'
import { createModels } from './models'
import { createWorld } from './world'

// The main entry point of the application. It initializes the world, models, and UI, and starts the rendering loop.
const world = await createWorld()
const models = createModels(world)
const { canvas, context, device } = world

// The UI starts before the fox is shown, so that it hears WORLD_SHOWN.
await ui.init({ canvas, context, device })
await models.show('fox')
// The shaders of the outline compile the first time it renders, which would stop the first select
// for a moment.
world.render(models.shown!.scene)

// Each frame updates the game, renders the scene, and draws the UI over it, last. The UI hears of
// what changed by events, and draws in each frame because the scene is drawn again under it.
const timer = new THREE.Timer()
function frame() {
    const shown = models.shown!
    timer.update()
    models.update(timer.getDelta())
    world.update()
    world.render(models.lit ? shown.scene : undefined)
    ui.update()
    requestAnimationFrame(frame)
}

requestAnimationFrame(frame)
