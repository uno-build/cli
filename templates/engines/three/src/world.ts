import { Canvas } from 'uno'
import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { outline } from 'three/addons/tsl/display/OutlineNode.js'
import { pass, uniform } from 'three/tsl'
import { LIT, type UIOptions } from './game'

export type World = Awaited<ReturnType<typeof createWorld>>

// Where the models stand and how they are drawn: the canvas and the WebGPU renderer of three, with
// the context and the device that the UI draws with too; the scene with its lights and a grid
// floor; and the camera, which fits the canvas, also when it resizes.
export async function createWorld() {
    const canvas = Canvas.init()
    const context = canvas.getContext('webgpu')
    const renderer = new THREE.WebGPURenderer({ canvas, context, antialias: true })
    await renderer.init()
    const { device } = renderer.backend as unknown as Pick<UIOptions, 'device'>

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x202530)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2))
    const sun = new THREE.DirectionalLight(0xffffff, 2)
    sun.position.set(2, 4, 3)
    scene.add(sun)
    // The floor under the model, a grid of 10 by 10 with a line every 0.5.
    scene.add(new THREE.GridHelper(10, 20, 0x5a6273, 0x363c48))

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
    camera.position.set(0, 1.5, 4)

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

    // The outline of a lit model, of the color of its label, drawn by a pipeline that renders the
    // scene to a texture and the edges of the model over it. It costs a few more passes, so the
    // frame renders the scene directly while nothing has an outline.
    const selectedObjects: THREE.Object3D[] = []
    const outlined = outline(scene, camera, { selectedObjects, edgeThickness: uniform(1.5) })
    const pipeline = new THREE.RenderPipeline(renderer)
    pipeline.outputNode = outlined.visibleEdge
        .mul(uniform(new THREE.Color(LIT)))
        // The parts behind something else, dimmer.
        .add(outlined.hiddenEdge.mul(uniform(new THREE.Color(LIT).multiplyScalar(0.3))))
        .mul(3)
        .add(pass(scene, camera))

    return {
        canvas,
        context,
        device,
        scene,
        camera,
        // The damping of the controls goes on in each frame.
        update() {
            controls.update()
        },
        // Renders the frame, with an outline around this object, if any.
        render(object: THREE.Object3D | undefined) {
            if (!object) return renderer.render(scene, camera)
            selectedObjects[0] = object
            pipeline.render()
        },
    }
}
