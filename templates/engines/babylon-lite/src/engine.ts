import { Canvas } from 'uno'
import {
    addToScene,
    computeMaxExtents,
    createArcRotateCamera,
    createDirectionalLight,
    createEngine,
    createHemisphericLight,
    createMeshFromData,
    createSceneContext,
    createShaderMaterial,
    enableMaterialStencil,
    getContainerMeshes,
    getMeshTriangles,
    getViewProjectionMatrix,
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
    type ArcRotateCamera,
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
} from './shared'

type World = Awaited<ReturnType<typeof createWorld>>
type Models = ReturnType<typeof createModels>
type Vec3Tuple = [number, number, number]
type Box = { min: Vec3Tuple; max: Vec3Tuple }
type SkeletonData = NonNullable<Mesh['skeleton']>

// A model in the scene: its name, its asset container, its root node, the animation it plays and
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
// returning the canvas, context and device that the UI draws with too.
export async function init(): Promise<UIOptions> {
    world = await createWorld()
    models = createModels(world)
    return { canvas: world.canvas, context: world.context, device: world.device }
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
    scene.clearColor = { r: 0x25 / 255, g: 0x25 / 255, b: 0x33 / 255, a: 1 }

    // Babylon Lite is left-handed and loads glTF mirrored on X, so seen from the camera at +Z the
    // X component of the sun direction is mirrored from the right-handed version.
    const hemisphere = createHemisphericLight([0, 1, 0], 2)
    hemisphere.groundColor = [0x44 / 255, 0x44 / 255, 0x44 / 255]
    addToScene(scene, hemisphere)
    addToScene(scene, createDirectionalLight([2, -4, -3], 2))
    addToScene(scene, createGrid(engine))

    // Starts at (0, 1.5, 4) looking at (0, 0.75, 0), around the middle of the model on the floor.
    const radius = Math.hypot(0.75, 4)
    const camera = createArcRotateCamera(Math.PI / 2, Math.acos(0.75 / radius), radius, {
        x: 0,
        y: 0.75,
        z: 0,
    })
    camera.fov = Math.PI / 4
    camera.nearPlane = 0.1
    camera.farPlane = 100
    scene.camera = camera

    // Dragging turns the camera around the model, pinching or the wheel zooms, and with damping it
    // slows down after letting go.
    const controls = createControls(camera, canvas)

    // What listens to the camera, told when it moves, while dragged or slowing down after, and when
    // the canvas resizes.
    const cameraListeners = new Set<() => void>()
    const cameraMoved = () => cameraListeners.forEach((listener) => listener())
    let seenVersion = camera.worldMatrixVersion

    // The engine sizes the canvas from its client size and devicePixelRatio. The camera takes its
    // aspect ratio from the engine.
    function resize() {
        resizeEngine(engine)
        cameraMoved()
    }
    resize()
    window.addEventListener('resize', resize)

    const outline = createOutline(canvas, engine, device, scene)
    let pendingDeltaMs = 0

    return {
        canvas,
        context,
        device,
        engine,
        scene,
        camera,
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
        // The damping of the controls goes on in each frame, and the listeners hear when the camera
        // moved since the frame before.
        update(delta: number) {
            pendingDeltaMs = delta * 1000
            controls.update()
            const version = camera.worldMatrixVersion
            if (version === seenVersion) return
            seenVersion = version
            cameraMoved()
        },
        // Renders the frame, with an outline around this container, if any.
        render(container: AssetContainer | undefined) {
            outline.around(container)
            renderFrame(engine, pendingDeltaMs)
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

// Orbit, zoom and pan controls for an ArcRotateCamera with damping: left drag or one finger orbits,
// right drag or two fingers pan, and the wheel or pinching zooms.
function createControls(camera: ArcRotateCamera, canvas: HTMLCanvasElement) {
    canvas.style.touchAction = 'none'
    canvas.addEventListener('contextmenu', (event) => event.preventDefault())

    const INERTIA = 0.9
    const MIN_RADIUS = 0.5
    const MIN_BETA = 0.01
    const MAX_BETA = Math.PI - MIN_BETA
    const EPSILON = 1e-5

    let vAlpha = 0
    let vBeta = 0
    let vRadius = 0
    let vPanX = 0
    let vPanY = 0

    const pointers = new Map<number, { x: number; y: number }>()
    let panning = false

    canvas.addEventListener('pointerdown', (event: PointerEvent) => {
        pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY })
        if (pointers.size === 1) panning = event.pointerType === 'mouse' && event.button !== 0
        try {
            canvas.setPointerCapture(event.pointerId)
        } catch {
            // Ignored when capture is unavailable.
        }
    })
    canvas.addEventListener('pointermove', (event: PointerEvent) => {
        const previous = pointers.get(event.pointerId)
        if (!previous) return
        const height = canvas.clientHeight || 1
        const factor = 1 - INERTIA
        if (pointers.size === 1) {
            const dx = event.offsetX - previous.x
            const dy = event.offsetY - previous.y
            previous.x = event.offsetX
            previous.y = event.offsetY
            if (panning) {
                const scale = factor * (camera.radius / height)
                vPanX += -dx * scale
                vPanY += dy * scale
            } else {
                const scale = factor * ((2 * Math.PI) / height)
                vAlpha += -dx * scale
                vBeta += -dy * scale
            }
        } else if (pointers.size === 2) {
            const [first, second] = [...pointers.values()] as [
                { x: number; y: number },
                { x: number; y: number },
            ]
            const prevDist = Math.hypot(first.x - second.x, first.y - second.y)
            const prevMidX = (first.x + second.x) / 2
            const prevMidY = (first.y + second.y) / 2
            previous.x = event.offsetX
            previous.y = event.offsetY
            const dist = Math.hypot(first.x - second.x, first.y - second.y)
            const midX = (first.x + second.x) / 2
            const midY = (first.y + second.y) / 2
            vRadius += -((dist - prevDist) / height) * camera.radius * 2 * factor
            const scale = factor * (camera.radius / height)
            vPanX += -(midX - prevMidX) * scale
            vPanY += (midY - prevMidY) * scale
        }
    })
    const release = (event: PointerEvent) => {
        pointers.delete(event.pointerId)
        if (pointers.size === 0) panning = false
        try {
            if (canvas.hasPointerCapture(event.pointerId))
                canvas.releasePointerCapture(event.pointerId)
        } catch {
            // Ignored when capture was already released.
        }
    }
    canvas.addEventListener('pointerup', release)
    canvas.addEventListener('pointercancel', release)
    canvas.addEventListener('wheel', (event: WheelEvent) => {
        event.preventDefault()
        const deltaY = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY
        vRadius += deltaY * 0.001 * camera.radius * (1 - INERTIA)
    })

    return {
        update() {
            if (!vAlpha && !vBeta && !vRadius && !vPanX && !vPanY) return
            camera.alpha += vAlpha
            camera.beta = Math.min(MAX_BETA, Math.max(MIN_BETA, camera.beta + vBeta))
            camera.radius = Math.max(MIN_RADIUS, camera.radius + vRadius)
            if (vPanX || vPanY) {
                // Columns 0 and 1 of the camera world matrix are its screen-right and screen-up axes.
                const w = camera.worldMatrix
                camera.target.x += w[0] * vPanX + w[4] * vPanY
                camera.target.y += w[1] * vPanX + w[5] * vPanY
                camera.target.z += w[2] * vPanX + w[6] * vPanY
            }
            vAlpha = Math.abs(vAlpha * INERTIA) < EPSILON ? 0 : vAlpha * INERTIA
            vBeta = Math.abs(vBeta * INERTIA) < EPSILON ? 0 : vBeta * INERTIA
            vRadius = Math.abs(vRadius * INERTIA) < EPSILON ? 0 : vRadius * INERTIA
            vPanX = Math.abs(vPanX * INERTIA) < EPSILON ? 0 : vPanX * INERTIA
            vPanY = Math.abs(vPanY * INERTIA) < EPSILON ? 0 : vPanY * INERTIA
        },
    }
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

// Whether a segment from origin along dir (t in [0, 1]) hits an axis-aligned box.
function intersectsBox(origin: Vec3Tuple, dir: Vec3Tuple, { min, max }: Box) {
    let tmin = 0
    let tmax = 1
    for (let axis = 0; axis < 3; axis++) {
        const d = dir[axis]!
        const o = origin[axis]!
        if (Math.abs(d) < 1e-7) {
            if (o < min[axis]! || o > max[axis]!) return false
        } else {
            let t1 = (min[axis]! - o) / d
            let t2 = (max[axis]! - o) / d
            if (t1 > t2) [t1, t2] = [t2, t1]
            if (t1 > tmin) tmin = t1
            if (t2 < tmax) tmax = t2
            if (tmin > tmax) return false
        }
    }
    return true
}

// The model shown and what happens to it: it is shown when the UI emits UI_SHOW, then it emits
// WORLD_SHOWN, or WORLD_SHOW_FAILED when it could not be loaded; its animation stops with UI_PAUSE
// and plays again with UI_PLAY; and createSelection lights it up.
function createModels({ canvas, engine, scene, camera, onCameraMove, prepareOutline }: World) {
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
        const group = container.animationGroups?.find((candidate) => candidate.name === animation)
        return { model, container, root, group, box }
    })

    let shown: Loaded | undefined
    let paused = false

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
            if (paused) pauseAnimation(next.group)
            else playAnimation(next.group)
        }
        shown = next
        console.log(`[babylon-lite] rendering the ${model}`)
        events.emit('WORLD_SHOWN', { model })
        moveLabel()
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
        const vp = getViewProjectionMatrix(camera, canvas.clientWidth / canvas.clientHeight)
        const invVP = invertMat4(vp)
        if (!invVP) return false
        const ndcX = (x / canvas.clientWidth) * 2 - 1
        const ndcY = 1 - (y / canvas.clientHeight) * 2
        // Babylon Lite uses reverse-Z: near is at ndcZ = 1 and far is at ndcZ = 0.
        const near = unproject(ndcX, ndcY, 1, invVP)
        const far = unproject(ndcX, ndcY, 0, invVP)
        return intersectsBox(
            near,
            [far[0] - near[0], far[1] - near[1], far[2] - near[2]],
            shown.box,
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
        // WORLD_LIT tells when the model lights up or is no longer lit.
        update() {
            selection.update()
        },
    }
}

// Whether the model is lit: while the mouse is over it or its label, and once a click or a tap on
// either selects it, until another one. A finger has no hover, and a drag that turns the camera is
// not a click. Another model shown starts unlit. hits tells whether the pointer at these CSS pixels
// of the canvas is on the model; update() emits WORLD_LIT when it lights up or is no longer lit,
// once a frame at most.
function createSelection(canvas: HTMLCanvasElement, hits: (x: number, y: number) => boolean) {
    let hovered = false
    let selected = false
    // The type of the pointer over the label of the model, if any.
    let label: string | undefined
    let lit = false

    events.on('WORLD_SHOWN', () => (hovered = selected = false))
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
