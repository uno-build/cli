import { Canvas } from 'uno'
import type { AssetContainer } from '@babylonjs/core/assetContainer.js'
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js'
import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine.js'
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js'
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js'
import { Axis } from '@babylonjs/core/Maths/math.axis.js'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { Scene } from '@babylonjs/core/scene.js'
import '@babylonjs/loaders/glTF/2.0/index.js'
import type { Frame, Model } from './shared'
import * as UI from './ui'

// Renders the fox from assets, or Michelle from the network, one at a time: the button of the UI
// switches between them.
// Fox: a Khronos glTF sample asset. Model by PixelMannen (CC0), rigging and animation by tomkranis,
// and glTF conversion by @AsoboStudio and @scurest (both CC BY 4.0), credited in
// assets/fox.LICENSE.md.
const canvas = Canvas.init()
const engine = new WebGPUEngine(canvas, { antialias: true, adaptToDeviceRatio: true })
await engine.initAsync()
// Without an input element the scene attaches no input, which needs DOM events uno does not have.
engine.getInputElement = () => null

const scene = new Scene(engine)
// glTF and the three.js version of this example are right-handed.
scene.useRightHandedSystem = true
scene.clearColor = Color4.FromHexString('#202530FF')
const hemisphere = new HemisphericLight('hemisphere', new Vector3(0, 1, 0), scene)
hemisphere.groundColor = Color3.FromHexString('#444444')
hemisphere.intensity = 2
const sun = new DirectionalLight('sun', new Vector3(-2, -4, -3), scene)
sun.intensity = 2

const camera = new FreeCamera('camera', new Vector3(0, 0, 5), scene)
camera.setTarget(Vector3.Zero())
camera.fov = Math.PI / 4
camera.minZ = 0.1
camera.maxZ = 100

// The engine sizes the canvas from its client size and devicePixelRatio. The camera takes its aspect
// ratio from the engine.
window.addEventListener('resize', () => engine.resize())

// The engine downloads with XMLHttpRequest, so the GLB arrives through fetch as data.
async function load(url: string) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
    return LoadAssetContainerAsync(new Uint8Array(await response.arrayBuffer()), scene, {
        pluginExtension: '.glb',
    })
}

// Scales a model to fit a unit cube and centers it.
// Returns its height.
function place(model: AbstractMesh) {
    const { min, max } = model.getHierarchyBoundingVectors()
    const size = max.subtract(min)
    const scale = 1.5 / Math.max(size.x, size.y, size.z)
    model.scaling.setAll(scale)
    model.position = min.add(max).scaleInPlace(-scale / 2)
    return size.y * scale
}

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

type Loaded = {
    model: Model
    container: AssetContainer
    root: AbstractMesh
    animation: string
    height: number
}
async function loadModel(model: Model): Promise<Loaded> {
    const { url, animation } = MODELS[model]
    const container = await load(url)
    const root = container.meshes[0]!
    // Measured in the scene, where its bounds are computed.
    container.addAllToScene()
    const height = place(root)
    container.removeAllFromScene()
    return { model, container, root, animation, height }
}

// Each model is loaded once, and again only when it failed.
const loaded: Partial<Record<Model, Promise<Loaded>>> = {}
let shown: Loaded | undefined
async function show(model: Model) {
    loaded[model] ??= loadModel(model).catch((error) => {
        delete loaded[model]
        throw error
    })
    const next = await loaded[model]
    shown?.container.animationGroups.forEach((group) => group.stop())
    shown?.container.removeAllFromScene()
    next.container.addAllToScene()
    // The loader starts the first animation, so every other one is stopped.
    next.container.animationGroups.forEach((group) =>
        group.name === next.animation ? group.start(true) : group.stop(),
    )
    shown = next
    console.log(`[babylon] rendering the ${model}`)
}
await show('fox')

// The animations play with the time of the scene, which stops while paused.
let paused = false
function setPaused(value: boolean) {
    paused = value
    scene.animationTimeScale = paused ? 0 : 1
}

// The UI draws with the device and the context of Babylon.
await UI.init({
    canvas,
    context: canvas.getContext('webgpu')!,
    device: engine._device,
    show,
    setPaused,
})

// Where the top of the model is on the screen, for the label of the UI over it. The model is
// centered at the origin, so its top is at half its height.
function frameOf(shown: Loaded): Frame {
    const width = engine.getRenderWidth()
    const height = engine.getRenderHeight()
    const top = Vector3.Project(
        new Vector3(0, shown.height / 2 + 0.1, 0),
        Matrix.Identity(),
        scene.getTransformMatrix(),
        camera.viewport.toGlobal(width, height),
    )
    // Behind the camera, or past its far plane.
    // Babylon does not light the model yet, only three does.
    if (top.z > 1) return { model: shown.model, top: undefined, lit: false }
    // From the pixels of the render to the CSS pixels of the canvas.
    return {
        model: shown.model,
        lit: false,
        top: {
            x: (top.x * canvas.clientWidth) / width,
            y: (top.y * canvas.clientHeight) / height,
        },
    }
}

engine.runRenderLoop(() => {
    const delta = engine.getDeltaTime() / 1000
    if (!paused) shown?.root.rotate(Axis.Y, delta * 0.5)
    scene.render()
    // Submits the scene, which Babylon does at the end of the frame, so that the UI draws over it.
    engine.flushFramebuffer()
    UI.update(frameOf(shown!))
})
