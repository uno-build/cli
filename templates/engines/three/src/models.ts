import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { events, type Model } from './game'
import type { World } from './world'

// The fox from assets, or Michelle from the network, one at a time.
// Fox: a Khronos glTF sample asset. Model by PixelMannen (CC0), rigging and animation by tomkranis,
// and glTF conversion by @AsoboStudio and @scurest (both CC BY 4.0), credited in
// assets/fox.LICENSE.md.
// Michelle is a Mixamo character that three.js hosts for its examples. It is not licensed for
// redistribution, so the game only loads it from there: replace it with a model of your own before
// shipping.
const MICHELLE_URL =
    'https://raw.githubusercontent.com/mrdoob/three.js/r187/examples/models/gltf/Michelle.glb'
// Where each model is and the animation it plays.
const MODELS = {
    fox: { url: 'assets/fox.glb', animation: 'Walk' },
    michelle: { url: MICHELLE_URL, animation: 'SambaDance' },
}

// A model in the scene: its name, its object, the mixer of its animation and the box around it.
export type Loaded = {
    model: Model
    scene: THREE.Object3D
    mixer: THREE.AnimationMixer
    box: THREE.Box3
}

// Scales a model to 1.5 at most and stands it on the floor, at the middle. Returns the box around
// it, in the pose it was loaded with.
function place(model: THREE.Object3D) {
    const box = new THREE.Box3().setFromObject(model)
    const size = box.getSize(new THREE.Vector3())
    const scale = 1.5 / Math.max(size.x, size.y, size.z)
    model.scale.setScalar(scale)
    const center = box.getCenter(new THREE.Vector3())
    model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale)
    return new THREE.Box3().setFromObject(model)
}

// The model shown and what happens to it: it is shown when the UI emits UI_SHOW, then the models
// emit WORLD_SHOWN, or WORLD_SHOW_FAILED when it could not be loaded; its animation stops with
// UI_PAUSE and plays again with UI_PLAY; and it lights up while the mouse is over it or its label, and a click or a tap on
// either selects it, lit until another click.
export function createModels({ canvas, scene, camera, onCameraMove }: World) {
    const loader = new GLTFLoader()

    async function load(model: Model): Promise<Loaded> {
        const { url, animation } = MODELS[model]
        const gltf = await loader.loadAsync(url)
        const box = place(gltf.scene)
        const mixer = new THREE.AnimationMixer(gltf.scene)
        const clip = gltf.animations.find((clip) => clip.name === animation)
        if (clip) mixer.clipAction(clip).play()
        return { model, scene: gltf.scene, mixer, box }
    }

    // Each model is loaded once, and again only when it failed.
    const loaded: Partial<Record<Model, Promise<Loaded>>> = {}
    let shown: Loaded | undefined
    let paused = false
    let hovered = false
    let selected = false
    // The type of the pointer over the label of the model, if any.
    let label: string | undefined
    // Whether the model is lit, with the pointer over it or its label, or selected.
    const isLit = () => hovered || selected || label === 'mouse'
    let lit = false

    // Shows a model in place of the one shown, unlit, loading it the first time. It rejects when
    // the model could not be loaded, so that it can be tried again.
    async function show(model: Model) {
        loaded[model] ??= load(model).catch((error) => {
            delete loaded[model]
            throw error
        })
        const next = await loaded[model]
        if (shown) scene.remove(shown.scene)
        scene.add(next.scene)
        shown = next
        hovered = selected = false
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
        point.set(0, shown.box.max.y + 0.1, 0).project(camera)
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
    events.on('UI_LABEL_OVER', ({ pointerType }) => (label = pointerType))
    events.on('UI_LABEL_OUT', () => (label = undefined))
    events.on('UI_LABEL_CLICK', () => (selected = !selected))

    // Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on
    // its triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long
    // while without a JIT, as with Hermes on iOS.
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    function hits(x: number, y: number) {
        if (!shown) return false
        pointer.set((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2)
        raycaster.setFromCamera(pointer, camera)
        return raycaster.ray.intersectsBox(shown.box)
    }

    canvas.addEventListener('pointermove', (event: PointerEvent) => {
        // A finger has no hover, and its move is a drag.
        if (event.pointerType !== 'mouse') return
        hovered = hits(event.offsetX, event.offsetY)
    })
    canvas.addEventListener('pointerleave', () => {
        hovered = false
    })
    // A drag that turns the camera is not a click.
    let down: { x: number; y: number } | undefined
    canvas.addEventListener('pointerdown', (event: PointerEvent) => {
        down = { x: event.offsetX, y: event.offsetY }
    })
    canvas.addEventListener('pointerup', (event: PointerEvent) => {
        if (!down) return
        const moved = Math.hypot(event.offsetX - down.x, event.offsetY - down.y)
        down = undefined
        // A click on the label is not one on the model behind it too. The UI listens to the canvas
        // after the models, which listened first, so it tells that the pointer is over the label
        // before the pointerup: on the pointermove before it with a mouse, and on the pointerdown
        // with a finger, and that it is out after it.
        if (label) return
        if (moved < 5 && hits(event.offsetX, event.offsetY)) selected = !selected
    })

    return {
        get shown() {
            return shown
        },
        // Whether the model is lit, as WORLD_LIT last said.
        get lit() {
            return lit
        },
        show,
        // The animation of the model goes on, unless paused, and WORLD_LIT tells when the model
        // lights up or is no longer lit, once a frame at most.
        update(delta: number) {
            if (shown && !paused) shown.mixer.update(delta)
            if (isLit() === lit) return
            lit = !lit
            events.emit('WORLD_LIT', { lit })
        },
    }
}
