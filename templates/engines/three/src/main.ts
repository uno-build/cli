import { Canvas } from 'uno'
import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { outline } from 'three/addons/tsl/display/OutlineNode.js'
import { pass, uniform } from 'three/tsl'
import { Emitter, LIT, type Frame, type GameEvents, type Model, type UIOptions } from './game'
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
camera.position.set(0, 1.5, 4)

// The floor under the model, a grid of 10 by 10 with a line every 0.5.
scene.add(new THREE.GridHelper(10, 20, 0x5a6273, 0x363c48))

function resize() {
    renderer.setPixelRatio(devicePixelRatio)
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
    camera.aspect = canvas.clientWidth / canvas.clientHeight
    camera.updateProjectionMatrix()
}
resize()
window.addEventListener('resize', resize)

// Dragging turns the camera around the model, pinching or the wheel zooms, and with damping it
// slows down after letting go.
const controls = new OrbitControls(camera, canvas)
controls.enableDamping = true
// Around the middle of the model, which stands on the floor.
controls.target.set(0, 0.75, 0)

const loader = new GLTFLoader()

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

type Loaded = { model: Model; scene: THREE.Object3D; mixer: THREE.AnimationMixer; box: THREE.Box3 }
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
    hovered = selected = false
    selectedObjects[0] = next.scene
    console.log(`[three] rendering the ${model}`)
}
// The model lights up while the mouse is over it, and a click or a tap on it selects it, lit until
// another click on it. A drag that turns the camera is not a click.
const raycaster = new THREE.Raycaster()
const pointer = new THREE.Vector2()
let hovered = false
let selected = false
// Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on its
// triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long while
// without a JIT, as with Hermes on iOS.
function hits(x: number, y: number) {
    if (!shown) return false
    pointer.set((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2)
    raycaster.setFromCamera(pointer, camera)
    return raycaster.ray.intersectsBox(shown.box)
}

// Lit, the model has an outline of the color of the label, drawn by a pipeline that renders the
// scene to a texture and the edges of the model over it. It costs a few more passes, so that the
// frame renders the scene directly while the model is not lit.
const selectedObjects: THREE.Object3D[] = []
const outlined = outline(scene, camera, { selectedObjects, edgeThickness: uniform(1.5) })
const pipeline = new THREE.RenderPipeline(renderer)
pipeline.outputNode = outlined.visibleEdge
    .mul(uniform(new THREE.Color(LIT)))
    // The parts behind something else, dimmer.
    .add(outlined.hiddenEdge.mul(uniform(new THREE.Color(LIT).multiplyScalar(0.3))))
    .mul(3)
    .add(pass(scene, camera))

canvas.addEventListener('pointermove', (event: PointerEvent) => {
    // A finger has no hover, and its move is a drag.
    if (event.pointerType !== 'mouse') return
    const over = hits(event.offsetX, event.offsetY)
    hovered = over
})
canvas.addEventListener('pointerleave', () => {
    hovered = false
})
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

await show('fox')
// The UI emits show, pause and play, and hears back when the model is shown or could not be.
const events = new Emitter<GameEvents>()
events.on('show', ({ model }) => {
    show(model).then(
        () => events.emit('shown', { model }),
        (error) => events.emit('showFailed', { model, error }),
    )
})
events.on('pause', () => setPaused(true))
events.on('play', () => setPaused(false))
await UI.init({ canvas, context, device, events })
// Its shaders compile the first time it renders, which would stop the first select for a moment.
pipeline.render()

// Where the top of the model is on the screen, for the label of the UI over it.
const top = new THREE.Vector3()
function frameOf(shown: Loaded): Frame {
    top.set(0, shown.box.max.y + 0.1, 0).project(camera)
    // Behind the camera, or past its far plane.
    const lit = hovered || selected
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

const timer = new THREE.Timer()
function frame() {
    timer.update()
    const delta = timer.getDelta()
    if (shown && !paused) shown.mixer.update(delta)
    controls.update()
    if (hovered || selected) pipeline.render()
    else renderer.render(scene, camera)
    UI.update(frameOf(shown!))
    requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
