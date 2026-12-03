import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { Emitter, GameEvents, Model } from './game'
import type { World } from './world'

// The fox from assets, or a dancer from the network, one at a time.
// Fox: a Khronos glTF sample asset. Model by PixelMannen (CC0), rigging and animation by tomkranis,
// and glTF conversion by @AsoboStudio and @scurest (both CC BY 4.0), credited in
// assets/fox.LICENSE.md.
// Michelle is a Mixamo character that three.js hosts for its examples. It is not licensed for
// redistribution, so the game only loads it from there: replace it with a model of your own before
// shipping.
const DANCER_URL =
    'https://raw.githubusercontent.com/mrdoob/three.js/r187/examples/models/gltf/Michelle.glb'
// Where each model is and the animation it plays.
const MODELS = {
    fox: { url: 'assets/fox.glb', animation: 'Walk' },
    dancer: { url: DANCER_URL, animation: 'SambaDance' },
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

// The model shown and what happens to it: it is shown when the UI emits show, then the models emit
// shown, or showFailed when it could not be loaded; its animation stops with pause and plays again
// with play; and it lights up while the mouse is over it, and a click or a tap on it selects it,
// lit until another click on it.
export function createModels({ canvas, scene, camera }: World, events: Emitter<GameEvents>) {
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
        events.emit('shown', { model })
    }

    events.on('show', ({ model }) => {
        show(model).catch((error) => events.emit('showFailed', { model, error }))
    })
    events.on('pause', () => (paused = true))
    events.on('play', () => (paused = false))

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
        if (moved < 5 && hits(event.offsetX, event.offsetY)) selected = !selected
    })

    return {
        get shown() {
            return shown
        },
        // Whether the model is lit, with the pointer over it or selected.
        get lit() {
            return hovered || selected
        },
        show,
        // The animation of the model goes on, unless paused.
        update(delta: number) {
            if (shown && !paused) shown.mixer.update(delta)
        },
    }
}
