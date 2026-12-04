import { Canvas } from 'uno'
import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import {
    cameraProjectionMatrix,
    Fn,
    modelViewProjection,
    normalLocal,
    transformNormalToView,
    uniform,
    vec4,
} from 'three/tsl'
import { LIT, type UIOptions } from './game'

export type World = Awaited<ReturnType<typeof createWorld>>

// The width of the outline, in CSS pixels.
const OUTLINE = 2

// Where the models stand and how they are drawn: the canvas and the WebGPU renderer of three, with
// the context and the device that the UI draws with too; the scene with its lights and a grid
// floor; and the camera, which fits the canvas, also when it resizes.
export async function createWorld() {
    const canvas = Canvas.init()
    const context = canvas.getContext('webgpu')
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

    // The outline of a lit model, of the color of its label: an inverted hull, a copy of each of
    // its meshes that shows only its back faces, pushed out along the normals by the same pixels
    // all around, so that it peeks out behind the edges of the model. The model marks its pixels
    // in the stencil buffer, and the hull is drawn after it, only on the pixels that are not
    // marked: around the model, and not where one of its parts is in front of another. It is one
    // more draw of the model, with no pass over the whole screen. Its width in clip space, which
    // resize sets.
    const width = uniform(new THREE.Vector2())
    function resizeOutline() {
        width.value.set((2 * OUTLINE) / canvas.clientWidth, (2 * OUTLINE) / canvas.clientHeight)
    }
    resizeOutline()
    window.addEventListener('resize', resizeOutline)
    const material = new THREE.MeshBasicNodeMaterial({
        color: LIT,
        side: THREE.BackSide,
        stencilWrite: true,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilRef: 1,
    })
    material.vertexNode = Fn(() => {
        // Typed as a plain node, it is the position in clip space.
        const clip = (modelViewProjection as THREE.Node<'vec4'>).toVar()
        const normal = cameraProjectionMatrix.mul(vec4(transformNormalToView(normalLocal), 0)).xy
        // Multiplied by w, it is the same width near and far.
        clip.xy.addAssign(normal.normalize().mul(width).mul(clip.w))
        return clip
    })()
    // The hull of each object, made the first time it is outlined.
    const hulls = new WeakMap<THREE.Object3D, THREE.Mesh[]>()
    const none: THREE.Mesh[] = []
    let outlined = none

    function hullsOf(object: THREE.Object3D) {
        let hull = hulls.get(object)
        if (!hull) {
            hull = createHulls(object, material)
            hulls.set(object, hull)
        }
        return hull
    }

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
            const next = object ? hullsOf(object) : none
            if (next !== outlined) {
                for (const hull of outlined) hull.visible = false
                for (const hull of next) hull.visible = true
                outlined = next
            }
            renderer.render(scene, camera)
        },
    }
}

// A hull for each mesh of this object, as its child, so that it moves with it: a skinned mesh has a
// skinned one, with its skeleton, so that it plays the same animation. The hulls are hidden until
// they are outlined, and are drawn after the meshes, which mark their pixels in the stencil buffer.
function createHulls(object: THREE.Object3D, material: THREE.Material) {
    const meshes: THREE.Mesh[] = []
    object.traverse((child) => {
        if (child instanceof THREE.Mesh) meshes.push(child)
    })
    return meshes.map((mesh) => {
        const geometry = hullGeometry(mesh.geometry)
        let hull: THREE.Mesh
        if (mesh instanceof THREE.SkinnedMesh) {
            const skinned = new THREE.SkinnedMesh(geometry, material)
            skinned.bind(mesh.skeleton, mesh.bindMatrix)
            hull = skinned
        } else {
            hull = new THREE.Mesh(geometry, material)
        }
        // Its bounds would be posed on the CPU, which takes a long while without a JIT, as with
        // Hermes on iOS: it is as big as its mesh, so it is drawn when its mesh is.
        hull.frustumCulled = false
        hull.visible = false
        hull.renderOrder = 1
        for (const marked of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            marked.stencilWrite = true
            marked.stencilRef = 1
            marked.stencilZPass = THREE.ReplaceStencilOp
        }
        mesh.add(hull)
        return hull
    })
}

// The geometry of a mesh, with the same attributes but smooth normals: the average of those of the
// faces around each point, also where the mesh has a vertex for each face, as on a sharp edge or a
// flat-shaded model like the fox. Pushed out along the normals of each face, the hull would split
// open at its edges.
function hullGeometry(geometry: THREE.BufferGeometry) {
    const position = geometry.getAttribute('position')
    const index = geometry.getIndex()
    const count = index ? index.count : position.count
    const vertex = (i: number) => (index ? index.getX(i) : i)
    // The vertices at the same point have one normal.
    const points = new Map<string, THREE.Vector3>()
    const key = (v: number) =>
        `${position.getX(v).toFixed(5)},${position.getY(v).toFixed(5)},${position.getZ(v).toFixed(5)}`
    const a = new THREE.Vector3()
    const b = new THREE.Vector3()
    const c = new THREE.Vector3()
    for (let i = 0; i + 2 < count; i += 3) {
        const vertices = [vertex(i), vertex(i + 1), vertex(i + 2)]
        a.fromBufferAttribute(position, vertices[0])
        b.fromBufferAttribute(position, vertices[1])
        c.fromBufferAttribute(position, vertices[2])
        // As big as the face, so that a big face weighs more than a small one.
        const face = c.sub(b).cross(a.sub(b))
        for (const v of vertices) {
            const k = key(v)
            const normal = points.get(k)
            if (normal) normal.add(face)
            else points.set(k, face.clone())
        }
    }
    const normals = new Float32Array(position.count * 3)
    for (let v = 0; v < position.count; v++) {
        const normal = points.get(key(v))?.normalize()
        if (normal) normal.toArray(normals, v * 3)
    }
    const hull = new THREE.BufferGeometry()
    hull.setIndex(index)
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
        if (name !== 'normal') hull.setAttribute(name, attribute)
    }
    hull.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
    return hull
}
