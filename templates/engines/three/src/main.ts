import * as THREE from 'three/webgpu'
import type { Frame } from './game'
import { createModels, type Loaded } from './models'
import * as UI from './ui'
import { createWorld, type World } from './world'

// Renders the fox, or Michelle, one at a time: the button of the UI switches between them.
// world.ts draws the scene and models.ts has the model in it. The UI talks with them by the events
// of game.ts: it emits UI_SHOW, UI_PAUSE and UI_PLAY, and the models emit WORLD_SHOWN, or
// WORLD_SHOW_FAILED.
const world = await createWorld()
const models = createModels(world)

await models.show('fox')
const { canvas, context, device } = world
await UI.init({ canvas, context, device })
// The shaders of the outline compile the first time it renders, which would stop the first select
// for a moment.
world.render(models.shown!.scene)

// Where the top of the model is on the screen, for the label of the UI over it.
const top = new THREE.Vector3()
function frameOf({ canvas, camera }: World, shown: Loaded, lit: boolean): Frame {
    top.set(0, shown.box.max.y + 0.1, 0).project(camera)
    // Behind the camera, or past its far plane.
    if (top.z > 1) return { model: shown.model, top: undefined, lit }
    return {
        model: shown.model,
        lit,
        top: {
            x: ((top.x + 1) / 2) * canvas.clientWidth,
            y: ((1 - top.y) / 2) * canvas.clientHeight,
        },
    }
}

// Each frame updates the game, renders the scene, and draws the UI over it, last.
const timer = new THREE.Timer()
function frame() {
    timer.update()
    const shown = models.shown!
    models.update(timer.getDelta())
    world.update()
    world.render(models.lit ? shown.scene : undefined)
    UI.update(frameOf(world, shown, models.lit))
    requestAnimationFrame(frame)
}

requestAnimationFrame(frame)
