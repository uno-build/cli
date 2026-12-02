import { Canvas } from 'uno'
import type { AssetContainer } from '@babylonjs/core/assetContainer.js'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js'
import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine.js'
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js'
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js'
import { Axis } from '@babylonjs/core/Maths/math.axis.js'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js'
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { Scene } from '@babylonjs/core/scene.js'
import '@babylonjs/loaders/glTF/2.0/index.js'

// Renders a local GLB and one from the network side by side. Both models are Khronos glTF sample
// assets. Fox: model by PixelMannen (CC0), rigging and animation by tomkranis, and glTF conversion
// by @AsoboStudio and @scurest (both CC BY 4.0).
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
    return LoadAssetContainerAsync(new Uint8Array(await response.arrayBuffer()), scene, {
        pluginExtension: '.glb',
    })
}
const [fox, helmet] = await Promise.all([
    load('assets/fox.glb'),
    load(
        'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/DamagedHelmet/glTF-Binary/DamagedHelmet.glb',
    ),
])

// Scales a model to fit a unit cube and centers it at x.
function place(container: AssetContainer, x: number) {
    container.addAllToScene()
    const model = container.meshes[0]!
    const { min, max } = model.getHierarchyBoundingVectors()
    const size = max.subtract(min)
    const scale = 1.5 / Math.max(size.x, size.y, size.z)
    model.scaling.setAll(scale)
    model.position = min.add(max).scaleInPlace(-scale / 2)
    model.position.x += x
    return model
}
const fox_model = place(fox, -0.9)
const helmet_model = place(helmet, 0.9)

// The loader starts the first animation, so every other one is stopped.
fox.animationGroups.forEach((group) => (group.name === 'Walk' ? group.start(true) : group.stop()))

engine.runRenderLoop(() => {
    const delta = engine.getDeltaTime() / 1000
    fox_model.rotate(Axis.Y, delta * 0.5)
    helmet_model.rotate(Axis.Y, delta * 0.5)
    scene.render()
})
console.log('[babylon] rendering Fox.glb and DamagedHelmet.glb')
