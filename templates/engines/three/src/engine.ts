import { Canvas } from 'uno'
import UIThree from 'uno/ui/UIThree'
import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import {
    cameraProjectionMatrix,
    Fn,
    modelViewProjection,
    normalLocal,
    transformNormalToView,
    uniform,
    vec4,
} from 'three/tsl'
import {
    cached,
    CLICK_DISTANCE,
    events,
    LABEL_GAP,
    LIT,
    MODEL_SIZE,
    MODELS,
    OUTLINE_WIDTH,
    type Model,
    type UIOptions,
    type WorldUI,
    type WorldUIOptions,
} from './shared'

type World = Awaited<ReturnType<typeof createWorld>>
type Models = ReturnType<typeof createModels>

// A model in the scene: its name, its object, the mixer and clips of its animations, the action
// and name of the one playing, and the box around it.
type Loaded = {
    model: Model
    scene: THREE.Object3D
    mixer: THREE.AnimationMixer
    clips: THREE.AnimationClip[]
    action: THREE.AnimationAction | undefined
    animation: string | undefined
    box: THREE.Box3
}

let world: World | undefined
let models: Models | undefined

// Initializes the WebGPU renderer, scene, camera, controls, model loader and pointer selection,
// returning the canvas, context, device and world-space UI factory that the UI draws with too.
export async function init(): Promise<UIOptions> {
    world = await createWorld()
    models = createModels(world)
    return {
        canvas: world.canvas,
        context: world.context,
        device: world.device,
        createWorldUI: world.createWorldUI,
    }
}

// Shows the first model and precompiles the outline shaders, which would otherwise pause the first
// select for a moment.
export async function start() {
    await models!.show('fox')
    world!.render(models!.shown!.scene)
}

// Advances the model animation, pointer selection and camera damping.
export function update(delta: number) {
    models!.update(delta)
    world!.update()
}

// Renders the scene, with an outline around the shown model while it is lit.
export function render() {
    world!.render(models!.lit ? models!.shown!.scene : undefined)
}

// Where the models stand and how they are drawn: the canvas and the WebGPU renderer of three, with
// the context and the device that the UI draws with too; the scene with its lights and a grid
// floor; and the camera, which fits the canvas, also when it resizes.
async function createWorld() {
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

    const BASE_FOV = 45
    const MIN_ASPECT = 0.7
    const BASE_HALF_TAN = Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2))

    const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.1, 100)
    // Hero 3/4 view: frames the character on the left and its world-space inspector on the right.
    camera.position.set(-2.85, 1.3, 3.94)

    // What listens to the camera, told when it moves, while dragged or slowing down after, and when
    // the canvas resizes.
    const cameraListeners = new Set<() => void>()
    const cameraMoved = () => cameraListeners.forEach((listener) => listener())
    // Where the camera was when the listeners last heard of it.
    const seen = new THREE.Matrix4()

    function resize() {
        renderer.setPixelRatio(devicePixelRatio)
        renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
        const aspect = canvas.clientWidth / canvas.clientHeight
        camera.aspect = aspect
        // Keep horizontal framing constant on tall portrait screens (e.g. 19.5:9 / 20:9 phones) so
        // the character and side panel never clip off the left/right edges.
        camera.fov =
            aspect < MIN_ASPECT
                ? THREE.MathUtils.radToDeg(2 * Math.atan(BASE_HALF_TAN * (MIN_ASPECT / aspect)))
                : BASE_FOV
        camera.updateProjectionMatrix()
        cameraMoved()
    }
    resize()
    window.addEventListener('resize', resize)

    // Dragging turns the camera around the model, pinching or the wheel zooms, and with damping it
    // slows down after letting go.
    const controls = new OrbitControls(camera, canvas)
    controls.enableDamping = true
    // Centered toward the side panel so the character sits closer to the left and both frame cleanly.
    controls.target.set(0.86, 0.68, -0.06)
    controls.update()

    const outline = createOutline(canvas)
    let worldPlane: THREE.Mesh | undefined

    // Mounts a world-space UI plane beside the model, angled toward the hero 3/4 camera.
    async function createWorldUI({
        resources,
        textureWidth,
        textureHeight,
        worldWidth,
        worldHeight,
    }: WorldUIOptions): Promise<WorldUI> {
        const { ui, plane } = await UIThree.create({
            resources,
            texture_width: textureWidth,
            texture_height: textureHeight,
            world_width: worldWidth,
            world_height: worldHeight,
            createMaterial: () => new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }),
        })
        plane.position.set(1.8, worldHeight / 2, 0.09)
        plane.rotation.y = -0.95
        const home = { position: plane.position.clone(), quaternion: plane.quaternion.clone() }
        plane.renderOrder = 2
        plane.visible = false
        scene.add(plane)
        worldPlane = plane
        return {
            get root() {
                return ui.root
            },
            create: () => ui.create(),
            setViewport: (width, height) => ui.setViewport(width, height),
            setDevicePixelRatio: (ratio) => ui.setDevicePixelRatio(ratio),
            update: () => ui.update(),
            draw: () => ui.draw(),
            setVisible(visible: boolean) {
                plane.visible = visible
                // Opened again, it is back where it started, wherever it was dragged.
                if (visible) {
                    plane.position.copy(home.position)
                    plane.quaternion.copy(home.quaternion)
                }
                // Detach the camera while hidden so raycasts skip the invisible panel.
                ui.setCamera((visible ? camera : null) as unknown as THREE.Camera)
            },
            startDrag: (pointer, end) => dragPlane(plane, pointer, end),
        }
    }

    // Moves the plane like a window: grabbed, it turns to face the camera, parallel to it, with the
    // point grabbed still under the pointer, and follows the pointer on that plane; the controls stop
    // turning the camera until the pointer goes up.
    const dragRay = new THREE.Raycaster()
    const dragOn = new THREE.Plane()
    const dragNormal = new THREE.Vector3()
    const dragOffset = new THREE.Vector3()
    const dragPointer = new THREE.Vector2()
    const dragPoint = new THREE.Vector3()
    function aimDragRay(clientX: number, clientY: number) {
        const rect = canvas.getBoundingClientRect()
        dragPointer.set(
            ((clientX - rect.left) / rect.width) * 2 - 1,
            1 - ((clientY - rect.top) / rect.height) * 2,
        )
        dragRay.setFromCamera(dragPointer, camera)
    }
    function dragPlane(
        plane: THREE.Mesh,
        { pointerId, clientX, clientY }: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>,
        onEnd: () => void,
    ) {
        aimDragRay(clientX, clientY)
        plane.updateWorldMatrix(true, false)
        const grab = dragRay.intersectObject(plane)[0]
        if (!grab) return false
        const local = plane.worldToLocal(grab.point.clone())
        plane.quaternion.copy(camera.quaternion)
        // Where the point grabbed went, turning: the plane moves back by as much.
        const turned = plane.localToWorld(local)
        plane.position.add(grab.point).sub(turned)
        dragOn.setFromNormalAndCoplanarPoint(camera.getWorldDirection(dragNormal), grab.point)
        dragOffset.subVectors(plane.position, grab.point)
        controls.enabled = false
        const move = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            aimDragRay(event.clientX, event.clientY)
            if (!dragRay.ray.intersectPlane(dragOn, dragPoint)) return
            plane.position.addVectors(dragPoint, dragOffset)
        }
        const end = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            controls.enabled = true
            canvas.removeEventListener('pointermove', move)
            canvas.removeEventListener('pointerup', end)
            canvas.removeEventListener('pointercancel', end)
            onEnd()
        }
        canvas.addEventListener('pointermove', move)
        canvas.addEventListener('pointerup', end)
        canvas.addEventListener('pointercancel', end)
        return true
    }

    return {
        canvas,
        context,
        device,
        scene,
        camera,
        get worldPlane() {
            return worldPlane
        },
        createWorldUI,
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

// Scales a model to MODEL_SIZE at most and stands it on the floor, at the middle. Returns the box
// around it, in the pose it was loaded with.
function place(model: THREE.Object3D) {
    const box = new THREE.Box3().setFromObject(model)
    const size = box.getSize(new THREE.Vector3())
    const scale = MODEL_SIZE / Math.max(size.x, size.y, size.z)
    model.scale.setScalar(scale)
    const center = box.getCenter(new THREE.Vector3())
    model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale)
    return new THREE.Box3().setFromObject(model)
}

// The model shown and what happens to it: it is shown when the UI emits UI_SHOW, then it emits
// WORLD_SHOWN, or WORLD_SHOW_FAILED when it could not be loaded; UI_ANIMATE switches its animation,
// UI_SPEED scales its playback speed, UI_PAUSE stops it and UI_PLAY plays it again; and
// createSelection lights it up and opens its world-space inspector panel.
function createModels(world: World) {
    const { canvas, scene, camera, onCameraMove } = world
    const loader = new GLTFLoader()

    // Each model is loaded once, and again only when it failed.
    const load = cached(async (model): Promise<Loaded> => {
        const { url, animation } = MODELS[model]
        const gltf = await loader.loadAsync(url)
        const box = place(gltf.scene)
        const mixer = new THREE.AnimationMixer(gltf.scene)
        const clips: THREE.AnimationClip[] = gltf.animations
        const initial = clips.find((clip) => clip.name === animation) ?? clips[0]
        const action = initial ? mixer.clipAction(initial) : undefined
        action?.play()
        return { model, scene: gltf.scene, mixer, clips, action, animation: initial?.name, box }
    })

    let shown: Loaded | undefined
    let paused = false
    let speed = 1

    // Shows a model in place of the one shown, loading it the first time. It rejects when the model
    // could not be loaded, so that it can be tried again.
    async function show(model: Model) {
        const next = await load(model)
        if (shown) scene.remove(shown.scene)
        scene.add(next.scene)
        shown = next
        // Apply the active animation pose at once, also while paused.
        shown.mixer.update(0)
        console.log(`[three] rendering the ${model}`)
        events.emit('WORLD_SHOWN', {
            model,
            animations: shown.clips.map((clip) => clip.name),
            animation: shown.animation,
        })
        moveLabel()
    }

    // Switches the model shown to another of its animations.
    function animate(animation: string) {
        if (!shown || shown.animation === animation) return
        const clip = shown.clips.find((clip) => clip.name === animation)
        if (!clip) return
        shown.action?.stop()
        const next = shown.mixer.clipAction(clip)
        next.reset().play()
        shown.action = next
        shown.animation = clip.name
        // Apply the first frame of the new animation at once, also while paused.
        shown.mixer.update(0)
    }

    // Where the top of the model is on the screen, for the label of the UI over it. It changes
    // only when the camera moves, the canvas resizes, or another model is shown: the box around the
    // model is that of the pose it was loaded with, so its animation does not move it.
    const point = new THREE.Vector3()
    function moveLabel() {
        if (!shown) return
        // Before the first frame the matrices of the camera are not those of where it is.
        camera.updateMatrixWorld()
        point.set(0, shown.box.max.y + LABEL_GAP, 0).project(camera)
        // Behind the camera, or past its far plane.
        if (point.z > 1) return events.emit('WORLD_LABEL_MOVED', { top: undefined })
        events.emit('WORLD_LABEL_MOVED', {
            top: {
                x: ((point.x + 1) / 2) * canvas.clientWidth,
                y: ((1 - point.y) / 2) * canvas.clientHeight,
            },
        })
    }
    onCameraMove(moveLabel)

    events.on('UI_SHOW', ({ model }) => {
        show(model).catch((error) => events.emit('WORLD_SHOW_FAILED', { model, error }))
    })
    events.on('UI_ANIMATE', ({ animation }) => animate(animation))
    events.on('UI_SPEED', ({ speed: next }) => (speed = next))
    events.on('UI_PAUSE', () => (paused = true))
    events.on('UI_PLAY', () => (paused = false))

    // Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on
    // its triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long
    // while without a JIT, as with Hermes on iOS.
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const hitPoint = new THREE.Vector3()
    const selection = createSelection(canvas, (x, y) => {
        if (!shown) return false
        pointer.set((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2)
        raycaster.setFromCamera(pointer, camera)
        const boxHit = raycaster.ray.intersectBox(shown.box, hitPoint)
        if (!boxHit) return false
        // Only block the model when the open world-space panel sits in front of it.
        const plane = world.worldPlane
        if (plane?.visible) {
            const planeHit = raycaster.intersectObject(plane)[0]
            if (planeHit && planeHit.distance < raycaster.ray.origin.distanceTo(boxHit)) {
                return false
            }
        }
        return true
    })

    return {
        get shown() {
            return shown
        },
        // Whether the model is lit, as WORLD_LIT last said.
        get lit() {
            return selection.lit
        },
        show,
        // The animation of the model goes on, unless paused, and WORLD_LIT / WORLD_SELECTED tell
        // when the model lights up or changes selection.
        update(delta: number) {
            if (shown && !paused) shown.mixer.update(delta * speed)
            selection.update()
        },
    }
}

// Whether the model is lit: while the mouse is over it or its label, and once a click or a tap on
// either selects it, until another one or UI_SELECT. A finger has no hover, and a drag that turns
// the camera is not a click. hits tells whether the pointer at these CSS pixels of the canvas is
// on the model; update() emits WORLD_LIT and WORLD_SELECTED when they change, once a frame at most.
function createSelection(canvas: HTMLCanvasElement, hits: (x: number, y: number) => boolean) {
    let hovered = false
    let selected = true
    // The type of the pointer over the label of the model, if any.
    let label: string | undefined
    let lit = false
    let lastSelected = false

    events.on('WORLD_SHOWN', () => (hovered = false))
    events.on('UI_SELECT', ({ selected: next }) => (selected = next))
    events.on('UI_LABEL_OVER', ({ pointerType }) => (label = pointerType))
    events.on('UI_LABEL_OUT', () => (label = undefined))
    events.on('UI_LABEL_CLICK', () => (selected = !selected))

    canvas.addEventListener('pointermove', (event: PointerEvent) => {
        if (event.pointerType !== 'mouse') return
        hovered = hits(event.offsetX, event.offsetY)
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
        // A click on the label is not one on the model behind it too. The UI listens to the canvas
        // after this, made before ui.init(), so it tells that the pointer is over the label before
        // the pointerup: on the pointermove before it with a mouse, and on the pointerdown with a
        // finger, and that it is out after it.
        if (label) return
        if (moved < CLICK_DISTANCE && hits(event.offsetX, event.offsetY)) selected = !selected
    })

    return {
        // Whether the model is lit, as WORLD_LIT last said.
        get lit() {
            return lit
        },
        update() {
            if (selected !== lastSelected) {
                lastSelected = selected
                events.emit('WORLD_SELECTED', { selected })
            }
            const next = hovered || selected || label === 'mouse'
            if (next === lit) return
            lit = next
            events.emit('WORLD_LIT', { lit })
        },
    }
}

// The outline of a lit model, of the color of its label: an inverted hull, a copy of each of its
// meshes that shows only its back faces, pushed out along the normals by the same pixels all
// around, so that it peeks out behind the edges of the model. The model marks its pixels in the
// stencil buffer, which the renderer needs, and the hull is drawn after it, only on the pixels that
// are not marked: around the model, and not where one of its parts is in front of another. It is
// one more draw of the model, with no pass over the whole screen.
function createOutline(canvas: HTMLCanvasElement) {
    // Its width in clip space, which follows the size of the canvas.
    const width = uniform(new THREE.Vector2())
    function resize() {
        width.value.set(
            (2 * OUTLINE_WIDTH) / canvas.clientWidth,
            (2 * OUTLINE_WIDTH) / canvas.clientHeight,
        )
    }
    resize()
    window.addEventListener('resize', resize)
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
        // Outlines this object, and no other, or none.
        around(object: THREE.Object3D | undefined) {
            const next = object ? hullsOf(object) : none
            if (next === outlined) return
            for (const hull of outlined) hull.visible = false
            for (const hull of next) hull.visible = true
            outlined = next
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
