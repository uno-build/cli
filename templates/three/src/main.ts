import { Canvas } from 'uno'
import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

// Renders a local GLB and one from the network side by side. Both models are Khronos glTF sample
// assets. Fox: model by PixelMannen (CC0), rigging and animation by tomkranis, and glTF conversion
// by @AsoboStudio and @scurest (both CC BY 4.0).
const canvas = Canvas.init()
const context = canvas.getContext('webgpu')
const renderer = new THREE.WebGPURenderer({ canvas, context, antialias: true })
await renderer.init()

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
const [fox, helmet] = await Promise.all([
    loader.loadAsync('assets/fox.glb'),
    loader.loadAsync(
        'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/DamagedHelmet/glTF-Binary/DamagedHelmet.glb',
    ),
])

// Scales a model to fit a unit cube and centers it at x.
function place(model: THREE.Object3D, x: number) {
    const box = new THREE.Box3().setFromObject(model)
    const size = box.getSize(new THREE.Vector3())
    const scale = 1.5 / Math.max(size.x, size.y, size.z)
    model.scale.setScalar(scale)
    model.position.copy(box.getCenter(new THREE.Vector3()).multiplyScalar(-scale))
    model.position.x += x
    scene.add(model)
}
place(fox.scene, -0.9)
place(helmet.scene, 0.9)

const mixer = new THREE.AnimationMixer(fox.scene)
const walk = fox.animations.find((clip) => clip.name === 'Walk')
if (walk) {
    mixer.clipAction(walk).play()
}

const timer = new THREE.Timer()
function frame() {
    timer.update()
    const delta = timer.getDelta()
    mixer.update(delta)
    fox.scene.rotation.y += delta * 0.5
    helmet.scene.rotation.y += delta * 0.5
    renderer.render(scene, camera)
    requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
console.log('[three] rendering Fox.glb and DamagedHelmet.glb')
