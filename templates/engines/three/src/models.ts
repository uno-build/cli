import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { cached, events, LABEL_GAP, MODEL_SIZE, MODELS, type Model } from './game'
import { createSelection } from './selection'
import type { World } from './world'

// A model in the scene: its name, its object, the mixer of its animation and the box around it.
export type Loaded = {
    model: Model
    scene: THREE.Object3D
    mixer: THREE.AnimationMixer
    box: THREE.Box3
}

// Scales a model to MODEL_SIZE at most and stands it on the floor, at the middle. Returns the box around
// it, in the pose it was loaded with.
function place(model: THREE.Object3D) {
    const box = new THREE.Box3().setFromObject(model)
    const size = box.getSize(new THREE.Vector3())
    const scale = MODEL_SIZE / Math.max(size.x, size.y, size.z)
    model.scale.setScalar(scale)
    const center = box.getCenter(new THREE.Vector3())
    model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale)
    return new THREE.Box3().setFromObject(model)
}

// The model shown and what happens to it: it is shown when the UI emits UI_SHOW, then the models
// emit WORLD_SHOWN, or WORLD_SHOW_FAILED when it could not be loaded; its animation stops with
// UI_PAUSE and plays again with UI_PLAY; and createSelection of selection.ts lights it up.
export function createModels({ canvas, scene, camera, onCameraMove }: World) {
    const loader = new GLTFLoader()

    // Each model is loaded once, and again only when it failed.
    const load = cached(async (model): Promise<Loaded> => {
        const { url, animation } = MODELS[model]
        const gltf = await loader.loadAsync(url)
        const box = place(gltf.scene)
        const mixer = new THREE.AnimationMixer(gltf.scene)
        const clip = gltf.animations.find((clip) => clip.name === animation)
        if (clip) mixer.clipAction(clip).play()
        return { model, scene: gltf.scene, mixer, box }
    })

    let shown: Loaded | undefined
    let paused = false

    // Shows a model in place of the one shown, loading it the first time. It rejects when the model
    // could not be loaded, so that it can be tried again.
    async function show(model: Model) {
        const next = await load(model)
        if (shown) scene.remove(shown.scene)
        scene.add(next.scene)
        shown = next
        console.log(`[three] rendering the ${model}`)
        events.emit('WORLD_SHOWN', { model })
        moveLabel()
    }

    // Where the top of the model is on the screen, for the label of the UI over it. It changes
    // only when the camera moves, the canvas resizes, or another model is shown: the box around the
    // model is that of the pose it was loaded with, so its animation does not move it.
    const point = new THREE.Vector3()
    function moveLabel() {
        if (!shown) return
        // Before the first frame the matrices of the camera are not those of where it is.
        camera.updateMatrixWorld()
        point.set(0, shown.box.max.y + LABEL_GAP, 0).project(camera)
        // Behind the camera, or past its far plane.
        if (point.z > 1) return events.emit('WORLD_LABEL_MOVED', { top: undefined })
        events.emit('WORLD_LABEL_MOVED', {
            top: {
                x: ((point.x + 1) / 2) * canvas.clientWidth,
                y: ((1 - point.y) / 2) * canvas.clientHeight,
            },
        })
    }
    onCameraMove(moveLabel)

    events.on('UI_SHOW', ({ model }) => {
        show(model).catch((error) => events.emit('WORLD_SHOW_FAILED', { model, error }))
    })
    events.on('UI_PAUSE', () => (paused = true))
    events.on('UI_PLAY', () => (paused = false))

    // Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on
    // its triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long
    // while without a JIT, as with Hermes on iOS.
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const selection = createSelection(canvas, (x, y) => {
        if (!shown) return false
        pointer.set((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2)
        raycaster.setFromCamera(pointer, camera)
        return raycaster.ray.intersectsBox(shown.box)
    })

    return {
        get shown() {
            return shown
        },
        // Whether the model is lit, as WORLD_LIT last said.
        get lit() {
            return selection.lit
        },
        show,
        // The animation of the model goes on, unless paused, and WORLD_LIT tells when the model
        // lights up or is no longer lit.
        update(delta: number) {
            if (shown && !paused) shown.mixer.update(delta)
            selection.update()
        },
    }
}
