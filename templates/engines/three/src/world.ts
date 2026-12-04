import { Canvas } from 'uno'
import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { UIOptions } from './game'
import { createOutline } from './outline'

export type World = Awaited<ReturnType<typeof createWorld>>

// Where the models stand and how they are drawn: the canvas and the WebGPU renderer of three, with
// the context and the device that the UI draws with too; the scene with its lights and a grid
// floor; and the camera, which fits the canvas, also when it resizes.
export async function createWorld() {
    const canvas = Canvas.init()
    const context = canvas.getContext('webgpu')
    // With a stencil buffer, for the outline.
    const renderer = new THREE.WebGPURenderer({ canvas, context, antialias: true, stencil: true })
    await renderer.init()
    const { device } = renderer.backend as unknown as Pick<UIOptions, 'device'>

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x252533)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2))
    const sun = new THREE.DirectionalLight(0xffffff, 2)
    sun.position.set(2, 4, 3)
    scene.add(sun)
    // The floor under the model, a grid of 10 by 10 with a line every 0.5.
    scene.add(new THREE.GridHelper(10, 20, 0x5a6273, 0x363c48))

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
    camera.position.set(0, 1.5, 4)

    // What listens to the camera, told when it moves, while dragged or slowing down after, and when
    // the canvas resizes.
    const cameraListeners = new Set<() => void>()
    const cameraMoved = () => cameraListeners.forEach((listener) => listener())
    // Where the camera was when the listeners last heard of it.
    const seen = new THREE.Matrix4()

    function resize() {
        renderer.setPixelRatio(devicePixelRatio)
        renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
        camera.aspect = canvas.clientWidth / canvas.clientHeight
        camera.updateProjectionMatrix()
        cameraMoved()
    }
    resize()
    window.addEventListener('resize', resize)

    // Dragging turns the camera around the model, pinching or the wheel zooms, and with damping it
    // slows down after letting go.
    const controls = new OrbitControls(camera, canvas)
    controls.enableDamping = true
    // Around the middle of the model, which stands on the floor.
    controls.target.set(0, 0.75, 0)

    const outline = createOutline(canvas)

    return {
        canvas,
        context,
        device,
        scene,
        camera,
        // Calls the listener when the camera moves.
        onCameraMove(listener: () => void) {
            cameraListeners.add(listener)
        },
        // The damping of the controls goes on in each frame, and the listeners hear when the camera
        // moved since the frame before, whatever moved it: the controls move it here, and also in
        // their own handlers, as for a step of the wheel, for which this update says no change.
        update() {
            controls.update()
            camera.updateMatrixWorld()
            if (camera.matrixWorld.equals(seen)) return
            seen.copy(camera.matrixWorld)
            cameraMoved()
        },
        // Renders the frame, with an outline around this object, if any.
        render(object: THREE.Object3D | undefined) {
            outline.around(object)
            renderer.render(scene, camera)
        },
    }
}
