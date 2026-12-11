import { Canvas } from 'uno'
import UIBabylonLite from 'uno/ui/UIBabylonLite'
import {
    addToScene,
    attachControl,
    computeMaxExtents,
    createArcRotateCamera,
    createDirectionalLight,
    createEngine,
    createHemisphericLight,
    createMeshFromData,
    createSceneContext,
    createShaderMaterial,
    decomposeMat4,
    enableMaterialPlugins,
    enableMaterialStencil,
    getCameraPosition,
    getContainerMeshes,
    getMeshTriangles,
    getViewProjectionMatrix,
    goToFrame,
    invertMat4,
    loadGltf,
    pauseAnimation,
    playAnimation,
    registerScene,
    renderFrame,
    resizeEngine,
    setMeshVisible,
    setShaderTexture,
    setShaderUniform,
    stopAnimation,
    type AnimationGroup,
    type AssetContainer,
    type EngineContext,
    type Mat4,
    type Mesh,
    type PbrMaterialProps,
    type SceneContext,
    type SceneNode,
    type ShaderMaterial,
    type Texture2D,
} from '@babylonjs/lite'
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
type Vec3Tuple = [number, number, number]
type Box = { min: Vec3Tuple; max: Vec3Tuple }
type SkeletonData = NonNullable<Mesh['skeleton']>

// A model in the scene: its name, its asset container, its root node, the animation playing and
// the box around it.
type Loaded = {
    model: Model
    container: AssetContainer
    root: SceneNode
    group: AnimationGroup | undefined
    box: Box
}

let world: World | undefined
let models: Models | undefined

// Initializes the WebGPU engine, scene, camera, controls, model loader and pointer selection,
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

// Shows the first model and registers the scene, compiling the model and outline pipelines before
// the first frame so that the first select does not pause.
export async function start() {
    await models!.show('fox')
    await world!.start()
}

// Advances pointer selection and camera damping, and keeps the frame delta for the render pass.
export function update(delta: number) {
    models!.update()
    world!.update(delta)
}

// Renders the scene, with an outline around the shown model while it is lit.
export function render() {
    world!.render(models!.lit ? models!.shown?.container : undefined)
}

// Parses a #RRGGBB hex color string into normalized RGBA floats.
function hexColor(hex: string): [number, number, number, number] {
    const value = parseInt(hex.slice(1), 16)
    return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, 1]
}

// Where the models stand and how they are drawn: the canvas and the WebGPU engine of Babylon Lite,
// with the context and the device that the UI draws with too; the scene with its lights and a grid
// floor; and the camera, which fits the canvas, also when it resizes.
async function createWorld() {
    const canvas = Canvas.init()
    const context = canvas.getContext('webgpu')!
    // Babylon Lite tags DOM canvases with data-engine, assuming setAttribute exists whenever
    // clientWidth does, which the native uno canvas does not define.
    canvas.setAttribute ??= () => {}
    // Enables per-material stencil state for the outline, before registerScene builds pipelines.
    enableMaterialStencil()
    const engine = await createEngine(canvas)
    const { _device: device } = engine as unknown as { _device: GPUDevice }

    const scene = createSceneContext(engine)
    // For the material plugin of the world-space UI plane, before registerScene builds pipelines.
    enableMaterialPlugins(scene)
    scene.clearColor = { r: 0x25 / 255, g: 0x25 / 255, b: 0x33 / 255, a: 1 }

    // Babylon Lite is left-handed and loads glTF mirrored on X, so seen from the camera at +Z the
    // X component of the sun direction is mirrored from the right-handed version.
    const hemisphere = createHemisphericLight([0, 1, 0], 2)
    hemisphere.groundColor = [0x44 / 255, 0x44 / 255, 0x44 / 255]
    addToScene(scene, hemisphere)
    addToScene(scene, createDirectionalLight([2, -4, -3], 2))
    addToScene(scene, createGrid(engine))

    const BASE_FOV = Math.PI / 4
    const MIN_ASPECT = 0.7
    const BASE_HALF_TAN = Math.tan(BASE_FOV / 2)

    // Hero 3/4 view: frames the character on the left and its world-space inspector on the right,
    // turning around a point toward the side panel so that both frame cleanly. Mirrored on X from
    // the right-handed version, as the glTF models are: from (-2.85, 1.3, 3.94) around
    // (0.86, 0.68, -0.06) there.
    const target = { x: -0.86, y: 0.68, z: -0.06 }
    const [dx, dy, dz] = [2.85 - target.x, 1.3 - target.y, 3.94 - target.z]
    const radius = Math.hypot(dx, dy, dz)
    const camera = createArcRotateCamera(Math.atan2(dz, dx), Math.acos(dy / radius), radius, target)
    camera.fov = BASE_FOV
    camera.nearPlane = 0.1
    camera.farPlane = 100
    scene.camera = camera

    // Dragging turns the camera around the model, pinching or the wheel zooms, and with damping it
    // slows down after letting go.
    if (canvas.style) canvas.style.touchAction = 'none'
    let detachControl = attachControl(camera, canvas, scene)

    // What listens to the camera, told when it moves, while dragged or slowing down after, and when
    // the canvas resizes.
    const cameraListeners = new Set<() => void>()
    const cameraMoved = () => cameraListeners.forEach((listener) => listener())
    let seenVersion = camera.worldMatrixVersion

    // The engine sizes the canvas from its client size and devicePixelRatio. The camera takes its
    // aspect ratio from the engine.
    function resize() {
        resizeEngine(engine)
        const aspect = canvas.clientWidth / (canvas.clientHeight || 1)
        // Keep horizontal framing constant on tall portrait screens (e.g. 19.5:9 / 20:9 phones) so
        // the character and side panel never clip off the left/right edges.
        camera.fov =
            aspect < MIN_ASPECT ? 2 * Math.atan(BASE_HALF_TAN * (MIN_ASPECT / aspect)) : BASE_FOV
        cameraMoved()
    }
    resize()
    window.addEventListener('resize', resize)

    const outline = createOutline(canvas, engine, device, scene)
    let pendingDeltaMs = 0
    let worldPlane: WorldPlane | undefined

    // Mounts a world-space UI plane beside the model, angled toward the hero 3/4 camera: mirrored on
    // X from the right-handed version, where it stands at (1.8, worldHeight / 2, 0.09) turned -0.95
    // around Y. Its front faces -Z, so it turns half a turn more to face the camera.
    async function createWorldUI({
        resources,
        textureWidth,
        textureHeight,
        worldWidth,
        worldHeight,
    }: WorldUIOptions): Promise<WorldUI> {
        const { ui, plane, material } = await UIBabylonLite.create({
            engine,
            scene,
            resources,
            texture_width: textureWidth,
            texture_height: textureHeight,
            world_width: worldWidth,
            world_height: worldHeight,
        })
        // Unlit, with the colors of its texture as they are, and seen from both sides.
        material.disableLighting = true
        material.emissiveColor = [1, 1, 1]
        material.backFaceCulling = false
        const home = { position: { x: -1.8, y: worldHeight / 2, z: 0.09 }, angle: 0.95 + Math.PI }
        function goHome() {
            plane.position.copyFrom(home.position)
            plane.rotationQuaternion.set(0, Math.sin(home.angle / 2), 0, Math.cos(home.angle / 2))
        }
        goHome()
        // Transparent, it is drawn after the model and its outline hulls, which are opaque.
        setMeshVisible(plane, false)
        addToScene(scene, plane)
        const placed = { plane, width: worldWidth, height: worldHeight }
        worldPlane = placed
        return {
            ui,
            setVisible(visible: boolean) {
                setMeshVisible(plane, visible)
                // Opened again, it is back where it started, wherever it was dragged.
                if (visible) goHome()
                // Detach the camera while hidden so picking skips the invisible panel.
                ui.setCamera((visible ? camera : null) as unknown as typeof camera)
            },
            startDrag: (pointer, end) => dragPlane(placed, pointer, end),
        }
    }

    // The ray under these client pixels, from the near plane, with its direction to the far plane:
    // a point on it is origin + t * direction, from t = 0 at the near plane to 1 at the far one.
    function rayAt(clientX: number, clientY: number) {
        const rect = canvas.getBoundingClientRect()
        const invVP = invertMat4(getViewProjectionMatrix(camera, rect.width / rect.height))
        if (!invVP) return undefined
        const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1
        const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2
        // Babylon Lite uses reverse-Z: near is at ndcZ = 1 and far is at ndcZ = 0.
        const origin = unproject(ndcX, ndcY, 1, invVP)
        const far = unproject(ndcX, ndcY, 0, invVP)
        const direction: Vec3Tuple = [far[0] - origin[0], far[1] - origin[1], far[2] - origin[2]]
        return { origin, direction }
    }

    // Moves the plane like a window: grabbed, it turns to face the camera, parallel to it, with the
    // point grabbed still under the pointer, and follows the pointer on that plane; the camera stops
    // turning until the pointer goes up.
    function dragPlane(
        placed: WorldPlane,
        { pointerId, clientX, clientY }: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>,
        onEnd: () => void,
    ) {
        const { plane } = placed
        const ray = rayAt(clientX, clientY)
        const t = ray && intersectPlane(ray.origin, ray.direction, placed)
        if (!ray || t === undefined) return false
        const grab = along(ray.origin, ray.direction, t)
        const local = transformPoint(invertMat4(composeMat4(plane))!, grab)
        plane.rotationQuaternion.copyFrom(decomposeMat4(camera.worldMatrix).rotation)
        // Where the point grabbed went, turning: the plane moves back by as much.
        const turned = transformPoint(composeMat4(plane), local)
        plane.position.set(
            plane.position.x + grab[0] - turned[0],
            plane.position.y + grab[1] - turned[1],
            plane.position.z + grab[2] - turned[2],
        )
        // The plane it moves on faces the camera, through the point grabbed.
        const eye = getCameraPosition(camera)
        const forward = normalize([
            camera.target.x - eye.x,
            camera.target.y - eye.y,
            camera.target.z - eye.z,
        ])
        const depth = dot(grab, forward)
        const offset: Vec3Tuple = [
            plane.position.x - grab[0],
            plane.position.y - grab[1],
            plane.position.z - grab[2],
        ]
        detachControl()
        const move = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            const ray = rayAt(event.clientX, event.clientY)
            if (!ray) return
            const facing = dot(ray.direction, forward)
            if (Math.abs(facing) < 1e-7) return
            const s = (depth - dot(ray.origin, forward)) / facing
            if (s < 0) return
            const point = along(ray.origin, ray.direction, s)
            plane.position.set(point[0] + offset[0], point[1] + offset[1], point[2] + offset[2])
        }
        const end = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            detachControl = attachControl(camera, canvas, scene)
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
        engine,
        scene,
        camera,
        get worldPlane() {
            return worldPlane
        },
        createWorldUI,
        rayAt,
        // Calls the listener when the camera moves.
        onCameraMove(listener: () => void) {
            cameraListeners.add(listener)
        },
        // Prepares the outline hulls for a loaded container so they build alongside its meshes.
        prepareOutline(container: AssetContainer) {
            outline.prepare(container)
        },
        // Registers the scene with the engine, compiling all model and outline pipelines upfront.
        async start() {
            await registerScene(scene)
        },
        // Keeps the frame delta for the render pass.
        update(delta: number) {
            pendingDeltaMs = delta * 1000
        },
        // Renders the frame, with an outline around this container, if any, and notifies listeners
        // if attachControl's before-render damping moved the camera.
        render(container: AssetContainer | undefined) {
            outline.around(container)
            renderFrame(engine, pendingDeltaMs)
            const version = camera.worldMatrixVersion
            if (version === seenVersion) return
            seenVersion = version
            cameraMoved()
        },
    }
}

const GRID_VERTEX_WGSL = /* wgsl */ `
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
};

@vertex
fn mainVertex(input: VertexInput) -> VertexOutput {
    var out: VertexOutput;
    out.position = shaderSystem.worldViewProjection * vec4<f32>(input.position, 1.0);
    out.color = input.color;
    return out;
}
`

const GRID_FRAGMENT_WGSL = /* wgsl */ `
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
};

@fragment
fn mainFragment(input: VertexOutput) -> @location(0) vec4<f32> {
    return input.color;
}
`

// The floor under the model, a grid of 10 by 10 with a line every 0.5.
function createGrid(engine: EngineContext) {
    const half = 5
    const divisions = 20
    const step = (half * 2) / divisions
    const center = hexColor('#5a6273')
    const line = hexColor('#363c48')
    const lineCount = (divisions + 1) * 2
    const positions = new Float32Array(lineCount * 2 * 3)
    const normals = new Float32Array(lineCount * 2 * 3)
    const colors = new Float32Array(lineCount * 2 * 4)
    const indices = new Uint32Array(lineCount * 2)
    let vertex = 0
    const segment = (
        x0: number,
        z0: number,
        x1: number,
        z1: number,
        c: [number, number, number, number],
    ) => {
        const p0 = vertex * 3
        const c0 = vertex * 4
        positions[p0] = x0
        positions[p0 + 2] = z0
        positions[p0 + 3] = x1
        positions[p0 + 5] = z1
        colors.set(c, c0)
        colors.set(c, c0 + 4)
        indices[vertex] = vertex
        indices[vertex + 1] = vertex + 1
        vertex += 2
    }
    for (let i = 0; i <= divisions; i++) {
        const k = -half + i * step
        const color = i === divisions / 2 ? center : line
        segment(-half, k, half, k, color)
        segment(k, -half, k, half, color)
    }
    const grid = createMeshFromData(
        engine,
        'grid',
        positions,
        normals,
        indices,
        undefined,
        undefined,
        undefined,
        colors,
    )
    grid.material = createShaderMaterial({
        name: 'grid',
        vertexSource: GRID_VERTEX_WGSL,
        fragmentSource: GRID_FRAGMENT_WGSL,
        attributes: ['position', 'color'],
        uniforms: ['worldViewProjection'],
        topology: 'line-list',
        backFaceCulling: false,
    })
    grid.pickable = false
    grid.renderOrder = 0
    return grid
}

// World-space axis-aligned bounding box of a list of meshes in their current pose.
function boundsOf(meshes: readonly Mesh[]): Box {
    const extents = computeMaxExtents(meshes)
    const min: Vec3Tuple = [Infinity, Infinity, Infinity]
    const max: Vec3Tuple = [-Infinity, -Infinity, -Infinity]
    for (const extent of extents) {
        for (let axis = 0; axis < 3; axis++) {
            if (extent.minimum[axis]! < min[axis]!) min[axis] = extent.minimum[axis]!
            if (extent.maximum[axis]! > max[axis]!) max[axis] = extent.maximum[axis]!
        }
    }
    return { min, max }
}

// Scales a model to MODEL_SIZE at most and stands it on the floor, at the middle. Returns the box
// around it, in the pose it was loaded with.
function place(container: AssetContainer): Box {
    const root = container.entities[0] as SceneNode
    const meshes = getContainerMeshes(container)
    const { min, max } = boundsOf(meshes)
    const scale = MODEL_SIZE / Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2])
    // Preserves the X-flip that loadGltf puts on the glTF root for the left-handed coordinate system.
    root.scaling.set(-scale, scale, scale)
    root.position.set(
        -((min[0] + max[0]) / 2) * scale,
        -min[1] * scale,
        -((min[2] + max[2]) / 2) * scale,
    )
    return boundsOf(meshes)
}

// Unprojects a clip-space point through an inverse view-projection matrix into world space.
function unproject(ndcX: number, ndcY: number, ndcZ: number, invVP: Mat4): Vec3Tuple {
    const x = ndcX * invVP[0] + ndcY * invVP[4] + ndcZ * invVP[8] + invVP[12]
    const y = ndcX * invVP[1] + ndcY * invVP[5] + ndcZ * invVP[9] + invVP[13]
    const z = ndcX * invVP[2] + ndcY * invVP[6] + ndcZ * invVP[10] + invVP[14]
    const w = ndcX * invVP[3] + ndcY * invVP[7] + ndcZ * invVP[11] + invVP[15]
    return [x / w, y / w, z / w]
}

// A column-major matrix times a point.
function transformPoint(m: Mat4, [x, y, z]: Vec3Tuple): Vec3Tuple {
    return [
        x * m[0] + y * m[4] + z * m[8] + m[12],
        x * m[1] + y * m[5] + z * m[9] + m[13],
        x * m[2] + y * m[6] + z * m[10] + m[14],
    ]
}

// The local matrix of a node without a parent, from its position, rotation and scaling as they are
// now: its worldMatrix follows them only at the next frame.
function composeMat4({ position: p, rotationQuaternion: q, scaling: s }: SceneNode): Mat4 {
    const { x, y, z, w } = q
    return [
        (1 - 2 * (y * y + z * z)) * s.x,
        2 * (x * y + z * w) * s.x,
        2 * (x * z - y * w) * s.x,
        0,
        2 * (x * y - z * w) * s.y,
        (1 - 2 * (x * x + z * z)) * s.y,
        2 * (y * z + x * w) * s.y,
        0,
        2 * (x * z + y * w) * s.z,
        2 * (y * z - x * w) * s.z,
        (1 - 2 * (x * x + y * y)) * s.z,
        0,
        p.x,
        p.y,
        p.z,
        1,
    ] as unknown as Mat4
}

function dot(a: Vec3Tuple, b: Vec3Tuple) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function normalize(v: Vec3Tuple): Vec3Tuple {
    const length = Math.hypot(v[0], v[1], v[2]) || 1
    return [v[0] / length, v[1] / length, v[2] / length]
}

// The point at t along a ray from origin along dir.
function along(origin: Vec3Tuple, dir: Vec3Tuple, t: number): Vec3Tuple {
    return [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t]
}

// The UI plane in the scene, with its size.
type WorldPlane = { plane: Mesh; width: number; height: number }

// Where a segment from origin along dir (t in [0, 1]) hits the UI plane, as its t, or undefined
// when it misses it.
function intersectPlane(origin: Vec3Tuple, dir: Vec3Tuple, { plane, width, height }: WorldPlane) {
    const inverse = invertMat4(composeMat4(plane))
    if (!inverse) return undefined
    const o = transformPoint(inverse, origin)
    const end = transformPoint(inverse, along(origin, dir, 1))
    const d: Vec3Tuple = [end[0] - o[0], end[1] - o[1], end[2] - o[2]]
    if (Math.abs(d[2]) < 1e-7) return undefined
    const t = -o[2] / d[2]
    if (t < 0 || t > 1) return undefined
    if (Math.abs(o[0] + d[0] * t) > width / 2 || Math.abs(o[1] + d[1] * t) > height / 2) {
        return undefined
    }
    return t
}

// Where a segment from origin along dir (t in [0, 1]) hits an axis-aligned box, as its t, or
// undefined when it misses it.
function intersectBox(origin: Vec3Tuple, dir: Vec3Tuple, { min, max }: Box) {
    let tmin = 0
    let tmax = 1
    for (let axis = 0; axis < 3; axis++) {
        const d = dir[axis]!
        const o = origin[axis]!
        if (Math.abs(d) < 1e-7) {
            if (o < min[axis]! || o > max[axis]!) return undefined
        } else {
            let t1 = (min[axis]! - o) / d
            let t2 = (max[axis]! - o) / d
            if (t1 > t2) [t1, t2] = [t2, t1]
            if (t1 > tmin) tmin = t1
            if (t2 < tmax) tmax = t2
            if (tmin > tmax) return undefined
        }
    }
    return tmin
}

// The model shown and what happens to it: it is shown when the UI emits UI_SHOW, then it emits
// WORLD_SHOWN, or WORLD_SHOW_FAILED when it could not be loaded; UI_ANIMATE switches its animation,
// UI_SPEED scales its playback speed, UI_PAUSE stops it and UI_PLAY plays it again; and
// createSelection lights it up and opens its world-space inspector panel.
function createModels(world: World) {
    const { canvas, engine, scene, camera, onCameraMove, prepareOutline, rayAt } = world
    async function loadGlb(url: string) {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
        return loadGltf(engine, await response.arrayBuffer())
    }

    // Each model is loaded once, and again only when it failed. Loaded models stay in the scene
    // and toggle visibility because removeFromScene permanently retires a mesh's GPU resources.
    const load = cached(async (model): Promise<Loaded> => {
        const { url, animation } = MODELS[model]
        const container = await loadGlb(url)
        const root = container.entities[0] as SceneNode
        // Mark the model's meshes in the stencil buffer before their pipelines are built.
        for (const mesh of getContainerMeshes(container)) {
            if (mesh.material) {
                ;(mesh.material as PbrMaterialProps).stencil = { passOp: 'increment-clamp' }
            }
        }
        addToScene(scene, container)
        container.animationGroups?.forEach((group) => stopAnimation(group))
        const box = place(container)
        prepareOutline(container)
        setMeshVisible(root, false)
        const groups = container.animationGroups ?? []
        const group = groups.find((candidate) => candidate.name === animation) ?? groups[0]
        return { model, container, root, group, box }
    })

    let shown: Loaded | undefined
    let paused = false
    let speed = 1

    // Plays this animation group from its first frame, which shows at once, also while paused.
    function start(group: AnimationGroup) {
        group.speedRatio = speed
        if (paused) {
            goToFrame(group, 0, engine)
        } else {
            group.currentTime = 0
            playAnimation(group)
        }
    }

    // Shows a model in place of the one shown, loading it the first time. It rejects when the model
    // could not be loaded, so that it can be tried again.
    async function show(model: Model) {
        const next = await load(model)
        if (shown) {
            if (shown.group) stopAnimation(shown.group)
            setMeshVisible(shown.root, false)
        }
        setMeshVisible(next.root, true)
        if (next.group) {
            next.group.speedRatio = speed
            if (paused) pauseAnimation(next.group)
            else playAnimation(next.group)
        }
        shown = next
        console.log(`[babylon-lite] rendering the ${model}`)
        events.emit('WORLD_SHOWN', {
            model,
            animations: (next.container.animationGroups ?? []).map((group) => group.name),
            animation: next.group?.name,
        })
        moveLabel()
    }

    // Switches the model shown to another of its animations.
    function animate(animation: string) {
        if (!shown || shown.group?.name === animation) return
        const group = shown.container.animationGroups?.find((group) => group.name === animation)
        if (!group) return
        if (shown.group) stopAnimation(shown.group)
        start(group)
        shown.group = group
    }

    // Where the top of the model is on the screen, for the label of the UI over it. It changes
    // only when the camera moves, the canvas resizes, or another model is shown: the box around the
    // model is that of the pose it was loaded with, so its animation does not move it.
    function moveLabel() {
        if (!shown || !canvas.clientWidth || !canvas.clientHeight) return
        const vp = getViewProjectionMatrix(camera, canvas.clientWidth / canvas.clientHeight)
        const y = shown.box.max[1] + LABEL_GAP
        const clipX = y * vp[4] + vp[12]
        const clipY = y * vp[5] + vp[13]
        const clipZ = y * vp[6] + vp[14]
        const clipW = y * vp[7] + vp[15]
        // Behind the camera, closer than near (ndcZ > 1) or past far (ndcZ < 0, reverse-Z).
        if (clipW <= 0) return events.emit('WORLD_LABEL_MOVED', { top: undefined })
        const ndcZ = clipZ / clipW
        if (ndcZ < 0 || ndcZ > 1) return events.emit('WORLD_LABEL_MOVED', { top: undefined })
        events.emit('WORLD_LABEL_MOVED', {
            top: {
                x: ((clipX / clipW + 1) / 2) * canvas.clientWidth,
                y: ((1 - clipY / clipW) / 2) * canvas.clientHeight,
            },
        })
    }
    onCameraMove(moveLabel)

    events.on('UI_SHOW', ({ model }) => {
        show(model).catch((error) => events.emit('WORLD_SHOW_FAILED', { model, error }))
    })
    events.on('UI_ANIMATE', ({ animation }) => animate(animation))
    events.on('UI_SPEED', ({ speed: next }) => {
        speed = next
        if (shown?.group) shown.group.speedRatio = speed
    })
    events.on('UI_PAUSE', () => {
        paused = true
        if (shown?.group) pauseAnimation(shown.group)
    })
    events.on('UI_PLAY', () => {
        paused = false
        if (shown?.group) playAnimation(shown.group)
    })

    // Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on
    // its triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long
    // while without a JIT, as with Hermes on iOS.
    const selection = createSelection(canvas, (x, y) => {
        if (!shown || !canvas.clientWidth || !canvas.clientHeight) return false
        const rect = canvas.getBoundingClientRect()
        const ray = rayAt(rect.left + x, rect.top + y)
        if (!ray) return false
        const boxHit = intersectBox(ray.origin, ray.direction, shown.box)
        if (boxHit === undefined) return false
        // The open world-space panel takes the pointer wherever it is under it, also behind the
        // model: its UI gets the click either way, so the model does not get it too.
        const placed = world.worldPlane
        return (
            !placed ||
            placed.plane.visible === false ||
            intersectPlane(ray.origin, ray.direction, placed) === undefined
        )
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
        // WORLD_LIT / WORLD_SELECTED tell when the model lights up or changes selection.
        update() {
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

const OUTLINE_VERTEX_STATIC_WGSL = /* wgsl */ `
@vertex
fn mainVertex(input: VertexInput) -> @builtin(position) vec4<f32> {
    var clip = shaderSystem.projection * (shaderSystem.view * (shaderSystem.world * vec4<f32>(input.position, 1.0)));
    let viewNormal = (shaderSystem.view * (shaderSystem.world * vec4<f32>(input.normal, 0.0))).xyz;
    let clipNormal = (shaderSystem.projection * vec4<f32>(viewNormal, 0.0)).xy;
    let len = length(clipNormal);
    if (len > 0.0) {
        clip = vec4<f32>(clip.xy + (clipNormal / len) * shaderUniforms.width * clip.w, clip.z, clip.w);
    }
    return clip;
}
`

const OUTLINE_VERTEX_SKIN4_WGSL = /* wgsl */ `
fn readBone(index: u32) -> mat4x4<f32> {
    let offset = i32(index) * 4;
    return mat4x4<f32>(
        textureLoad(boneSampler, vec2<i32>(offset + 0, 0), 0),
        textureLoad(boneSampler, vec2<i32>(offset + 1, 0), 0),
        textureLoad(boneSampler, vec2<i32>(offset + 2, 0), 0),
        textureLoad(boneSampler, vec2<i32>(offset + 3, 0), 0),
    );
}

@vertex
fn mainVertex(input: VertexInput) -> @builtin(position) vec4<f32> {
    let influence = readBone(input.joints.x) * input.weights.x
        + readBone(input.joints.y) * input.weights.y
        + readBone(input.joints.z) * input.weights.z
        + readBone(input.joints.w) * input.weights.w;
    let finalWorld = shaderSystem.world * influence;
    var clip = shaderSystem.projection * (shaderSystem.view * (finalWorld * vec4<f32>(input.position, 1.0)));
    let viewNormal = (shaderSystem.view * (finalWorld * vec4<f32>(input.normal, 0.0))).xyz;
    let clipNormal = (shaderSystem.projection * vec4<f32>(viewNormal, 0.0)).xy;
    let len = length(clipNormal);
    if (len > 0.0) {
        clip = vec4<f32>(clip.xy + (clipNormal / len) * shaderUniforms.width * clip.w, clip.z, clip.w);
    }
    return clip;
}
`

const OUTLINE_VERTEX_SKIN8_WGSL = /* wgsl */ `
fn readBone(index: u32) -> mat4x4<f32> {
    let offset = i32(index) * 4;
    return mat4x4<f32>(
        textureLoad(boneSampler, vec2<i32>(offset + 0, 0), 0),
        textureLoad(boneSampler, vec2<i32>(offset + 1, 0), 0),
        textureLoad(boneSampler, vec2<i32>(offset + 2, 0), 0),
        textureLoad(boneSampler, vec2<i32>(offset + 3, 0), 0),
    );
}

@vertex
fn mainVertex(input: VertexInput) -> @builtin(position) vec4<f32> {
    let influence = readBone(input.joints.x) * input.weights.x
        + readBone(input.joints.y) * input.weights.y
        + readBone(input.joints.z) * input.weights.z
        + readBone(input.joints.w) * input.weights.w
        + readBone(input.joints1.x) * input.weights1.x
        + readBone(input.joints1.y) * input.weights1.y
        + readBone(input.joints1.z) * input.weights1.z
        + readBone(input.joints1.w) * input.weights1.w;
    let finalWorld = shaderSystem.world * influence;
    var clip = shaderSystem.projection * (shaderSystem.view * (finalWorld * vec4<f32>(input.position, 1.0)));
    let viewNormal = (shaderSystem.view * (finalWorld * vec4<f32>(input.normal, 0.0))).xyz;
    let clipNormal = (shaderSystem.projection * vec4<f32>(viewNormal, 0.0)).xy;
    let len = length(clipNormal);
    if (len > 0.0) {
        clip = vec4<f32>(clip.xy + (clipNormal / len) * shaderUniforms.width * clip.w, clip.z, clip.w);
    }
    return clip;
}
`

const OUTLINE_FRAGMENT_WGSL = /* wgsl */ `
@fragment
fn mainFragment() -> @location(0) vec4<f32> {
    return shaderUniforms.color;
}
`

// The outline of a lit model, of the color of its label: an inverted hull, a copy of each of its
// meshes whose triangle winding is reversed so only its back faces show, pushed out along smooth
// normals by the same pixels all around, so that it peeks out behind the edges of the model. The
// model increments its pixels in the stencil buffer, and the hull is drawn after it only where the
// stencil is still 0: around the model, and not where one of its parts is in front of another.
function createOutline(
    canvas: HTMLCanvasElement,
    engine: EngineContext,
    device: GPUDevice,
    scene: SceneContext,
) {
    const color = hexColor(LIT)
    const width: [number, number] = [0, 0]
    const materials = new Set<ShaderMaterial>()
    const skeletonMaterials = new WeakMap<SkeletonData, ShaderMaterial>()
    let staticMaterial: ShaderMaterial | undefined
    let boneSampler: GPUSampler | undefined

    function updateWidth() {
        width[0] = (2 * OUTLINE_WIDTH) / (canvas.clientWidth || 1)
        width[1] = (2 * OUTLINE_WIDTH) / (canvas.clientHeight || 1)
        for (const material of materials) setShaderUniform(material, 'width', width)
    }
    updateWidth()
    window.addEventListener('resize', updateWidth)

    function createOutlineMaterial(skeleton: SkeletonData | null | undefined) {
        const has8Bones = !!(skeleton?.joints1Buffer && skeleton?.weights1Buffer)
        const material = createShaderMaterial({
            name: 'outline',
            vertexSource: !skeleton
                ? OUTLINE_VERTEX_STATIC_WGSL
                : has8Bones
                  ? OUTLINE_VERTEX_SKIN8_WGSL
                  : OUTLINE_VERTEX_SKIN4_WGSL,
            fragmentSource: OUTLINE_FRAGMENT_WGSL,
            attributes: !skeleton
                ? ['position', 'normal']
                : has8Bones
                  ? ['position', 'normal', 'joints', 'weights', 'joints1', 'weights1']
                  : ['position', 'normal', 'joints', 'weights'],
            uniforms: [
                'world',
                'view',
                'projection',
                { name: 'width', type: 'vec2<f32>', defaultValue: width },
                { name: 'color', type: 'vec4<f32>', defaultValue: color },
            ],
            samplers: skeleton ? [{ name: 'boneSampler', sampleType: 'unfilterable-float' }] : [],
            backFaceCulling: true,
        })
        // Draws only where the model did not mark the stencil buffer (still the pass default of 0).
        material.stencil = { compare: 'equal' }
        if (skeleton) {
            boneSampler ??= device.createSampler()
            const texture: Texture2D = {
                texture: skeleton.boneTexture,
                view: skeleton.boneTexture.createView(),
                sampler: boneSampler,
                width: skeleton.boneCount * 4,
                height: 1,
            }
            setShaderTexture(material, 'boneSampler', texture)
        }
        materials.add(material)
        return material
    }

    function materialFor(mesh: Mesh) {
        const skeleton = mesh.skeleton
        if (!skeleton) return (staticMaterial ??= createOutlineMaterial(null))
        let material = skeletonMaterials.get(skeleton)
        if (!material) {
            material = createOutlineMaterial(skeleton)
            skeletonMaterials.set(skeleton, material)
        }
        return material
    }

    // The hull meshes of each container, created once when the container is loaded.
    const hulls = new WeakMap<AssetContainer, Mesh[]>()
    const none: Mesh[] = []
    let outlined = none

    function prepare(container: AssetContainer) {
        let list = hulls.get(container)
        if (list) return list
        list = createHulls(container, engine, scene, materialFor)
        hulls.set(container, list)
        return list
    }

    return {
        prepare,
        // Outlines this container, and no other, or none.
        around(container: AssetContainer | undefined) {
            const next = container ? prepare(container) : none
            if (next === outlined) return
            for (const hull of outlined) setMeshVisible(hull, false)
            for (const hull of next) setMeshVisible(hull, true)
            outlined = next
        },
    }
}

// A hull for each mesh of this container, parented to it so that it moves with it: a skinned mesh
// shares its skeleton, so that it plays the same animation. The hulls are hidden until they are
// outlined, and are drawn after the meshes (renderOrder 110 > default 100), which mark their
// pixels in the stencil buffer.
function createHulls(
    container: AssetContainer,
    engine: EngineContext,
    scene: SceneContext,
    materialFor: (mesh: Mesh) => ShaderMaterial,
) {
    const result: Mesh[] = []
    for (const mesh of getContainerMeshes(container)) {
        const triangles = getMeshTriangles(mesh)
        if (!triangles || triangles.positions.length === 0 || triangles.indices.length === 0) continue
        const normals = smoothNormals(triangles.positions, triangles.indices)
        // Reverse triangle winding so backFaceCulling draws only back faces (inverted hull).
        const indices = triangles.indices
        for (let i = 0; i + 2 < indices.length; i += 3) {
            const tmp = indices[i + 1]!
            indices[i + 1] = indices[i + 2]!
            indices[i + 2] = tmp
        }
        const hull = createMeshFromData(
            engine,
            `${mesh.name}_outline`,
            triangles.positions,
            normals,
            indices,
        )
        hull.skeleton = mesh.skeleton ?? null
        hull.material = materialFor(mesh)
        // Parented for worldMatrix inheritance, without adding to mesh.children so toggling the
        // model's subtree visibility does not show its outline.
        hull.parent = mesh
        hull.pickable = false
        hull.renderOrder = 110
        setMeshVisible(hull, false)
        addToScene(scene, hull)
        result.push(hull)
    }
    return result
}

// Smooth normals for a hull mesh: the average of those of the faces around each point, also where
// the mesh has a vertex for each face, as on a sharp edge or a flat-shaded model like the fox.
// Pushed out along the normals of each face, the hull would split open at its edges.
function smoothNormals(positions: Float32Array, indices: Uint32Array) {
    const vertexCount = positions.length / 3
    // The vertices at the same point have one normal.
    const points = new Map<string, Vec3Tuple>()
    const key = (v: number) =>
        `${positions[v * 3]!.toFixed(5)},${positions[v * 3 + 1]!.toFixed(5)},${positions[v * 3 + 2]!.toFixed(5)}`
    for (let i = 0; i + 2 < indices.length; i += 3) {
        const v0 = indices[i]!
        const v1 = indices[i + 1]!
        const v2 = indices[i + 2]!
        const ax = positions[v0 * 3]!
        const ay = positions[v0 * 3 + 1]!
        const az = positions[v0 * 3 + 2]!
        const bx = positions[v1 * 3]!
        const by = positions[v1 * 3 + 1]!
        const bz = positions[v1 * 3 + 2]!
        const cx = positions[v2 * 3]!
        const cy = positions[v2 * 3 + 1]!
        const cz = positions[v2 * 3 + 2]!
        // As big as the face, so that a big face weighs more than a small one: (c - b) x (a - b).
        const cbx = cx - bx
        const cby = cy - by
        const cbz = cz - bz
        const abx = ax - bx
        const aby = ay - by
        const abz = az - bz
        const fx = cby * abz - cbz * aby
        const fy = cbz * abx - cbx * abz
        const fz = cbx * aby - cby * abx
        for (const v of [v0, v1, v2]) {
            const k = key(v)
            const normal = points.get(k)
            if (normal) {
                normal[0] += fx
                normal[1] += fy
                normal[2] += fz
            } else {
                points.set(k, [fx, fy, fz])
            }
        }
    }
    for (const normal of points.values()) {
        const len = Math.hypot(normal[0], normal[1], normal[2])
        if (len > 0) {
            normal[0] /= len
            normal[1] /= len
            normal[2] /= len
        }
    }
    const normals = new Float32Array(positions.length)
    for (let v = 0; v < vertexCount; v++) {
        const normal = points.get(key(v))
        if (!normal) continue
        normals[v * 3] = normal[0]
        normals[v * 3 + 1] = normal[1]
        normals[v * 3 + 2] = normal[2]
    }
    return normals
}
