import { Canvas } from 'uno'
import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { Model, UIOptions } from './game'
import * as UI from './ui'

// Renders the fox from assets, or a dancer from the network, one at a time: the button of the UI
// switches between them.
// Fox: a Khronos glTF sample asset. Model by PixelMannen (CC0), rigging and animation by tomkranis,
// and glTF conversion by @AsoboStudio and @scurest (both CC BY 4.0), credited in
// assets/fox.LICENSE.md.
const canvas = Canvas.init()
const context = canvas.getContext('webgpu')
const renderer = new THREE.WebGPURenderer({ canvas, context, antialias: true })
await renderer.init()
// The UI draws with the device of three.
const { device } = renderer.backend as unknown as Pick<UIOptions, 'device'>

const scene = new THREE.Scene()
scene.background = new THREE.Color(0x202530)
scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2))
const sun = new THREE.DirectionalLight(0xffffff, 2)
sun.position.set(2, 4, 3)
scene.add(sun)

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
camera.position.set(0, 0, 5)

function resize() {
    renderer.setPixelRatio(devicePixelRatio)
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
    camera.aspect = canvas.clientWidth / canvas.clientHeight
    camera.updateProjectionMatrix()
}
resize()
window.addEventListener('resize', resize)

const loader = new GLTFLoader()

// Scales a model to fit a unit cube and centers it.
function place(model: THREE.Object3D) {
    const box = new THREE.Box3().setFromObject(model)
    const size = box.getSize(new THREE.Vector3())
    const scale = 1.5 / Math.max(size.x, size.y, size.z)
    model.scale.setScalar(scale)
    model.position.copy(box.getCenter(new THREE.Vector3()).multiplyScalar(-scale))
}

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

type Loaded = { scene: THREE.Object3D; mixer: THREE.AnimationMixer }
async function load(model: Model): Promise<Loaded> {
    const { url, animation } = MODELS[model]
    const gltf = await loader.loadAsync(url)
    place(gltf.scene)
    const mixer = new THREE.AnimationMixer(gltf.scene)
    const clip = gltf.animations.find((clip) => clip.name === animation)
    if (clip) mixer.clipAction(clip).play()
    return { scene: gltf.scene, mixer }
}

// Each model is loaded once, and again only when it failed.
const loaded: Partial<Record<Model, Promise<Loaded>>> = {}
let shown: Loaded | undefined
let paused = false
function setPaused(value: boolean) {
    paused = value
}
async function show(model: Model) {
    loaded[model] ??= load(model).catch((error) => {
        delete loaded[model]
        throw error
    })
    const next = await loaded[model]
    if (shown) scene.remove(shown.scene)
    scene.add(next.scene)
    shown = next
    console.log(`[three] rendering the ${model}`)
}
await show('fox')
await UI.init({ canvas, context, device, show, setPaused })

const timer = new THREE.Timer()
function frame() {
    timer.update()
    const delta = timer.getDelta()
    if (shown && !paused) {
        shown.mixer.update(delta)
        shown.scene.rotation.y += delta * 0.5
    }
    renderer.render(scene, camera)
    UI.update()
    requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
