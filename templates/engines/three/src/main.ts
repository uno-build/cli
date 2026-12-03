import { Canvas } from 'uno'
import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import * as UI from './ui'

// Renders the fox from assets, and the Load Dancer button of the UI loads a dancer from the network
// next to it.
// Fox: a Khronos glTF sample asset. Model by PixelMannen (CC0), rigging and animation by tomkranis,
// and glTF conversion by @AsoboStudio and @scurest (both CC BY 4.0), credited in
// assets/fox.LICENSE.md.
const canvas = Canvas.init()
const context = canvas.getContext('webgpu')
const renderer = new THREE.WebGPURenderer({ canvas, context, antialias: true })
await renderer.init()
// The UI draws with the device of three.
const { device } = renderer.backend as unknown as Pick<UI.UIOptions, 'device'>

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
const fox = await loader.loadAsync('assets/fox.glb')

// Scales a model to fit a unit cube and centers it at x.
function place(model: THREE.Object3D, x: number) {
    model.scale.setScalar(1)
    model.position.set(0, 0, 0)
    const box = new THREE.Box3().setFromObject(model)
    const size = box.getSize(new THREE.Vector3())
    const scale = 1.5 / Math.max(size.x, size.y, size.z)
    model.scale.setScalar(scale)
    model.position.copy(box.getCenter(new THREE.Vector3()).multiplyScalar(-scale))
    model.position.x += x
    scene.add(model)
}
place(fox.scene, 0)

const mixer = new THREE.AnimationMixer(fox.scene)
const walk = fox.animations.find((clip) => clip.name === 'Walk')
if (walk) mixer.clipAction(walk).play()

// Michelle is a Mixamo character that three.js hosts for its examples. It is not licensed for
// redistribution, so the game only loads it from there: replace it with a model of your own before
// shipping.
const DANCER_URL =
    'https://raw.githubusercontent.com/mrdoob/three.js/r187/examples/models/gltf/Michelle.glb'
let dancer: THREE.Object3D | undefined
let dancerMixer: THREE.AnimationMixer | undefined
let loadingDancer = false
async function loadDancer() {
    if (dancer || loadingDancer) return
    loadingDancer = true
    try {
        const gltf = await loader.loadAsync(DANCER_URL)
        place(fox.scene, -0.9)
        place(gltf.scene, 0.9)
        dancerMixer = new THREE.AnimationMixer(gltf.scene)
        const samba = gltf.animations.find((clip) => clip.name === 'SambaDance')
        if (samba) dancerMixer.clipAction(samba).play()
        dancer = gltf.scene
        console.log('[three] rendering fox.glb and Michelle.glb')
    } catch (error) {
        console.error('[three] could not load the dancer:', error)
    } finally {
        loadingDancer = false
    }
}
await UI.init({ canvas, context, device, actions: { 'Load Dancer': loadDancer } })

const timer = new THREE.Timer()
function frame() {
    timer.update()
    const delta = timer.getDelta()
    mixer.update(delta)
    dancerMixer?.update(delta)
    fox.scene.rotation.y += delta * 0.5
    renderer.render(scene, camera)
    UI.update()
    requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
console.log('[three] rendering fox.glb')
