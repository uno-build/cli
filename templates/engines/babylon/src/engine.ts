import { Canvas } from 'uno'
import type { AssetContainer } from '@babylonjs/core/assetContainer.js'
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js'
import { TargetCamera } from '@babylonjs/core/Cameras/targetCamera.js'
import { Constants } from '@babylonjs/core/Engines/constants.js'
import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine.js'
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js'
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js'
import type { Material } from '@babylonjs/core/Materials/material.js'
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js'
import { Matrix, Vector2, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js'
import { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { Scene } from '@babylonjs/core/scene.js'
import '@babylonjs/core/ShadersWGSL/ShadersInclude/bonesDeclaration.js'
import '@babylonjs/core/ShadersWGSL/ShadersInclude/bonesVertex.js'
import '@babylonjs/loaders/glTF/2.0/glTFLoader.js'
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
type Box = { min: Vector3; max: Vector3 }

// A model in the scene: its name, its asset container, the animation it plays and the box around it.
type Loaded = {
    model: Model
    container: AssetContainer
    animation: string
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

// Shows the first model and precompiles the outline shaders, which would otherwise pause the first
// select for a moment.
export async function start() {
    await models!.show('fox')
    await world!.precompile(models!.shown!.container)
}

// Advances pointer selection and camera damping.
export function update(_delta: number) {
    models!.update()
    world!.update()
}

// Renders the scene, with an outline around the shown model while it is lit.
export function render() {
    world!.render(models!.lit ? models!.shown?.container : undefined)
}

// Where the models stand and how they are drawn: the canvas and the WebGPU engine of Babylon, with
// the context and the device that the UI draws with too; the scene with its lights and a grid
// floor; and the camera, which fits the canvas, also when it resizes.
async function createWorld() {
    const canvas = Canvas.init()
    const context = canvas.getContext('webgpu')!
    // With a stencil buffer, for the outline.
    const engine = new WebGPUEngine(canvas, {
        antialias: true,
        adaptToDeviceRatio: true,
        stencil: true,
    })
    await engine.initAsync()
    // Without an input element the scene attaches no input, whose device system probes DOM elements
    // uno does not have; createControls() handles pointer and wheel input directly on the canvas.
    engine.getInputElement = () => null
    const device = engine._device

    const scene = new Scene(engine)
    // glTF and the three.js version of this example are right-handed.
    scene.useRightHandedSystem = true
    scene.clearColor = Color4.FromHexString('#252533FF')
    // Rendering group 1 draws the outline hulls after the model, keeping the depth and stencil
    // buffers that group 0 wrote.
    scene.setRenderingAutoClearDepthStencil(1, false, false, false)

    const hemisphere = new HemisphericLight('hemisphere', new Vector3(0, 1, 0), scene)
    hemisphere.groundColor = Color3.FromHexString('#444444')
    hemisphere.intensity = 2
    const sun = new DirectionalLight('sun', new Vector3(-2, -4, -3), scene)
    sun.intensity = 2
    createGrid(scene)

    const camera = new TargetCamera('camera', new Vector3(0, 1.5, 4), scene)
    camera.fov = Math.PI / 4
    camera.minZ = 0.1
    camera.maxZ = 100

    // Dragging turns the camera around the middle of the model, which stands on the floor, pinching
    // or the wheel zooms, and with damping it slows down after letting go.
    const controls = createControls(camera, canvas, new Vector3(0, 0.75, 0))

    // What listens to the camera, told when it moves, while dragged or slowing down after, and when
    // the canvas resizes.
    const cameraListeners = new Set<() => void>()
    const cameraMoved = () => cameraListeners.forEach((listener) => listener())
    // Where the camera was when the listeners last heard of it.
    const seen = new Matrix()

    // The engine sizes the canvas from its client size and devicePixelRatio. The camera takes its
    // aspect ratio from the engine.
    function resize() {
        engine.resize()
        camera.getProjectionMatrix(true)
        cameraMoved()
    }
    resize()
    window.addEventListener('resize', resize)

    const outline = createOutline(canvas, scene)

    // Renders the frame, with an outline around this container, if any, and ends the frame so that
    // the UI draws over the submitted scene.
    function render(container: AssetContainer | undefined) {
        outline.around(container)
        engine.beginFrame()
        scene.render(false)
        engine.endFrame()
    }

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
        // The damping of the controls goes on in each frame, and the listeners hear when the camera
        // moved since the frame before.
        update() {
            controls.update()
            const view = camera.getViewMatrix(true)
            if (view.equals(seen)) return
            seen.copyFrom(view)
            cameraMoved()
        },
        // Compiles the outline shaders for this container and warms its render pipeline.
        async precompile(container: AssetContainer) {
            outline.around(container)
            await scene.whenReadyAsync()
            render(container)
        },
        render,
    }
}

const GRID_VERTEX_WGSL = `
attribute position: vec3f;
attribute color: vec4f;
uniform worldViewProjection: mat4x4f;
varying vColor: vec4f;

@vertex
fn main(input: VertexInputs) -> FragmentInputs {
    vertexOutputs.position = uniforms.worldViewProjection * vec4f(vertexInputs.position, 1.0);
    vertexOutputs.vColor = vertexInputs.color;
}
`

const GRID_FRAGMENT_WGSL = `
varying vColor: vec4f;

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
    fragmentOutputs.color = input.vColor;
}
`

// The floor under the model, a grid of 10 by 10 with a line every 0.5.
function createGrid(scene: Scene) {
    const half = 5
    const divisions = 20
    const step = (half * 2) / divisions
    const center = Color4.FromHexString('#5a6273FF')
    const line = Color4.FromHexString('#363c48FF')
    const positions: number[] = []
    const colors: number[] = []
    const indices: number[] = []
    let index = 0
    const segment = (x0: number, z0: number, x1: number, z1: number, c: Color4) => {
        positions.push(x0, 0, z0, x1, 0, z1)
        colors.push(c.r, c.g, c.b, c.a, c.r, c.g, c.b, c.a)
        indices.push(index++, index++)
    }
    for (let i = 0; i <= divisions; i++) {
        const k = -half + i * step
        const color = i === divisions / 2 ? center : line
        segment(-half, k, half, k, color)
        segment(k, -half, k, half, color)
    }
    const grid = new Mesh('grid', scene)
    grid.setVerticesData(VertexBuffer.PositionKind, positions)
    grid.setVerticesData(VertexBuffer.ColorKind, colors)
    grid.setIndices(indices)
    const material = new ShaderMaterial(
        'grid',
        scene,
        { vertexSource: GRID_VERTEX_WGSL, fragmentSource: GRID_FRAGMENT_WGSL },
        {
            attributes: [VertexBuffer.PositionKind, VertexBuffer.ColorKind],
            uniforms: ['worldViewProjection'],
            shaderLanguage: ShaderLanguage.WGSL,
        },
    )
    material.fillMode = Constants.MATERIAL_LineListDrawMode
    grid.material = material
    grid.isPickable = false
    return grid
}

// Orbit, zoom and pan controls for a TargetCamera with damping: left drag or one finger orbits,
// right drag or two fingers pan, and the wheel or pinching zooms.
function createControls(camera: TargetCamera, canvas: HTMLCanvasElement, target: Vector3) {
    canvas.style.touchAction = 'none'
    canvas.addEventListener('contextmenu', (event) => event.preventDefault())

    const INERTIA = 0.9
    const MIN_RADIUS = 0.5
    const MIN_PHI = 0.01
    const MAX_PHI = Math.PI - MIN_PHI
    const EPSILON = 1e-5

    const offset = camera.position.subtract(target)
    let radius = offset.length()
    let theta = Math.atan2(offset.x, offset.z)
    let phi = Math.acos(Math.max(-1, Math.min(1, offset.y / (radius || 1))))

    let vTheta = 0
    let vPhi = 0
    let vRadius = 0
    let vPanX = 0
    let vPanY = 0

    const forward = new Vector3()
    const right = new Vector3()
    const up = new Vector3()

    function apply() {
        const sinPhi = Math.sin(phi)
        camera.position.set(
            target.x + radius * sinPhi * Math.sin(theta),
            target.y + radius * Math.cos(phi),
            target.z + radius * sinPhi * Math.cos(theta),
        )
        camera.setTarget(target)
    }
    apply()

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
                const scale = factor * (radius / height)
                vPanX += -dx * scale
                vPanY += dy * scale
            } else {
                const scale = factor * ((2 * Math.PI) / height)
                vTheta += -dx * scale
                vPhi += -dy * scale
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
            vRadius += -((dist - prevDist) / height) * radius * 2 * factor
            const scale = factor * (radius / height)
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
        vRadius += deltaY * 0.001 * radius * (1 - INERTIA)
    })

    return {
        update() {
            if (!vTheta && !vPhi && !vRadius && !vPanX && !vPanY) return
            theta += vTheta
            phi = Math.min(MAX_PHI, Math.max(MIN_PHI, phi + vPhi))
            radius = Math.max(MIN_RADIUS, radius + vRadius)
            if (vPanX || vPanY) {
                target.subtractToRef(camera.position, forward).normalize()
                Vector3.CrossToRef(forward, Vector3.UpReadOnly, right).normalize()
                Vector3.CrossToRef(right, forward, up)
                target.addInPlaceFromFloats(
                    right.x * vPanX + up.x * vPanY,
                    right.y * vPanX + up.y * vPanY,
                    right.z * vPanX + up.z * vPanY,
                )
            }
            apply()
            vTheta = Math.abs(vTheta * INERTIA) < EPSILON ? 0 : vTheta * INERTIA
            vPhi = Math.abs(vPhi * INERTIA) < EPSILON ? 0 : vPhi * INERTIA
            vRadius = Math.abs(vRadius * INERTIA) < EPSILON ? 0 : vRadius * INERTIA
            vPanX = Math.abs(vPanX * INERTIA) < EPSILON ? 0 : vPanX * INERTIA
            vPanY = Math.abs(vPanY * INERTIA) < EPSILON ? 0 : vPanY * INERTIA
        },
    }
}

// Scales a model to MODEL_SIZE at most and stands it on the floor, at the middle. Returns the box
// around it, in the pose it was loaded with.
function place(model: AbstractMesh): Box {
    const { min, max } = model.getHierarchyBoundingVectors(true)
    const size = max.subtract(min)
    const scale = MODEL_SIZE / Math.max(size.x, size.y, size.z)
    model.scaling.setAll(scale)
    const center = min.add(max).scaleInPlace(0.5)
    model.position.set(-center.x * scale, -min.y * scale, -center.z * scale)
    return model.getHierarchyBoundingVectors(true)
}

// Whether a ray from origin along dir hits an axis-aligned box.
function intersectsBox(origin: Vector3, dir: Vector3, { min, max }: Box) {
    let tmin = 0
    let tmax = 1
    for (const axis of ['x', 'y', 'z'] as const) {
        const d = dir[axis]
        const o = origin[axis]
        if (Math.abs(d) < 1e-7) {
            if (o < min[axis] || o > max[axis]) return false
        } else {
            let t1 = (min[axis] - o) / d
            let t2 = (max[axis] - o) / d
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
function createModels({ canvas, engine, scene, camera, onCameraMove }: World) {
    // The engine downloads with XMLHttpRequest, so the GLB arrives through fetch as data.
    async function loadGlb(url: string) {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
        return LoadAssetContainerAsync(new Uint8Array(await response.arrayBuffer()), scene, {
            pluginExtension: '.glb',
        })
    }

    // Each model is loaded once, and again only when it failed.
    const load = cached(async (model): Promise<Loaded> => {
        const { url, animation } = MODELS[model]
        const container = await loadGlb(url)
        const root = container.meshes[0]!
        // Measured in the scene, where its bounds are computed, in its load pose.
        container.addAllToScene()
        container.animationGroups.forEach((group) => group.stop())
        const box = place(root)
        container.removeAllFromScene()
        return { model, container, animation, box }
    })

    let shown: Loaded | undefined

    // Shows a model in place of the one shown, loading it the first time. It rejects when the model
    // could not be loaded, so that it can be tried again.
    async function show(model: Model) {
        const next = await load(model)
        shown?.container.animationGroups.forEach((group) => group.stop())
        shown?.container.removeAllFromScene()
        next.container.addAllToScene()
        // The loader starts the first animation, so every other one is stopped.
        next.container.animationGroups.forEach((group) =>
            group.name === next.animation ? group.start(true) : group.stop(),
        )
        shown = next
        console.log(`[babylon] rendering the ${model}`)
        events.emit('WORLD_SHOWN', { model })
        moveLabel()
    }

    // Where the top of the model is on the screen, for the label of the UI over it. It changes
    // only when the camera moves, the canvas resizes, or another model is shown: the box around the
    // model is that of the pose it was loaded with, so its animation does not move it.
    const point = new Vector3()
    const top = new Vector3()
    function moveLabel() {
        if (!shown) return
        const width = engine.getRenderWidth()
        const height = engine.getRenderHeight()
        if (!width || !height) return
        // Before the first frame the matrices of the camera are not those of where it is.
        const transform = camera.getViewMatrix(true).multiply(camera.getProjectionMatrix())
        point.set(0, shown.box.max.y + LABEL_GAP, 0)
        Vector3.ProjectToRef(
            point,
            Matrix.IdentityReadOnly,
            transform,
            camera.viewport.toGlobal(width, height),
            top,
        )
        // Behind the camera, or past its far plane.
        if (top.z < 0 || top.z > 1) return events.emit('WORLD_LABEL_MOVED', { top: undefined })
        // From the pixels of the render to the CSS pixels of the canvas.
        events.emit('WORLD_LABEL_MOVED', {
            top: {
                x: (top.x * canvas.clientWidth) / width,
                y: (top.y * canvas.clientHeight) / height,
            },
        })
    }
    onCameraMove(moveLabel)

    events.on('UI_SHOW', ({ model }) => {
        show(model).catch((error) => events.emit('WORLD_SHOW_FAILED', { model, error }))
    })
    // The animations play with the time of the scene, which stops while paused.
    events.on('UI_PAUSE', () => (scene.animationTimeScale = 0))
    events.on('UI_PLAY', () => (scene.animationTimeScale = 1))

    // Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on
    // its triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long
    // while without a JIT, as with Hermes on iOS.
    const vp = new Matrix()
    const invVP = new Matrix()
    const near = new Vector3()
    const far = new Vector3()
    const dir = new Vector3()
    const selection = createSelection(canvas, (x, y) => {
        if (!shown || !canvas.clientWidth || !canvas.clientHeight) return false
        camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), vp)
        vp.invertToRef(invVP)
        const ndcX = (x / canvas.clientWidth) * 2 - 1
        const ndcY = 1 - (y / canvas.clientHeight) * 2
        Vector3.TransformCoordinatesFromFloatsToRef(ndcX, ndcY, 0, invVP, near)
        Vector3.TransformCoordinatesFromFloatsToRef(ndcX, ndcY, 1, invVP, far)
        far.subtractToRef(near, dir)
        return intersectsBox(near, dir, shown.box)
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

const OUTLINE_VERTEX_WGSL = `
attribute position: vec3f;
attribute normal: vec3f;
#include<bonesDeclaration>
uniform world: mat4x4f;
uniform view: mat4x4f;
uniform projection: mat4x4f;
uniform width: vec2f;

@vertex
fn main(input: VertexInputs) -> FragmentInputs {
    var finalWorld: mat4x4f = uniforms.world;
    #include<bonesVertex>
    var clip: vec4f = uniforms.projection * (uniforms.view * (finalWorld * vec4f(vertexInputs.position, 1.0)));
    let viewNormal = (uniforms.view * (finalWorld * vec4f(vertexInputs.normal, 0.0))).xyz;
    let clipNormal = (uniforms.projection * vec4f(viewNormal, 0.0)).xy;
    let len = length(clipNormal);
    if (len > 0.0) {
        // Multiplied by w, it is the same width near and far.
        clip = vec4f(clip.xy + (clipNormal / len) * uniforms.width * clip.w, clip.z, clip.w);
    }
    vertexOutputs.position = clip;
}
`

const OUTLINE_FRAGMENT_WGSL = `
uniform color: vec4f;

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
    fragmentOutputs.color = uniforms.color;
}
`

// The outline of a lit model, of the color of its label: an inverted hull, a copy of each of its
// meshes that shows only its back faces, pushed out along the normals by the same pixels all
// around, so that it peeks out behind the edges of the model. The model marks its pixels in the
// stencil buffer, which the engine needs, and the hull is drawn after it, only on the pixels that
// are not marked: around the model, and not where one of its parts is in front of another. It is
// one more draw of the model, with no pass over the whole screen.
function createOutline(canvas: HTMLCanvasElement, scene: Scene) {
    const material = new ShaderMaterial(
        'outline',
        scene,
        { vertexSource: OUTLINE_VERTEX_WGSL, fragmentSource: OUTLINE_FRAGMENT_WGSL },
        {
            attributes: [VertexBuffer.PositionKind, VertexBuffer.NormalKind],
            uniforms: ['world', 'view', 'projection', 'width', 'color'],
            shaderLanguage: ShaderLanguage.WGSL,
        },
    )
    material.setColor4('color', Color4.FromHexString(`${LIT}FF`))
    // Show only back faces, drawn only where the model did not mark the stencil buffer.
    material.backFaceCulling = true
    material.cullBackFaces = false
    material.stencil.enabled = true
    material.stencil.func = Constants.NOTEQUAL
    material.stencil.backFunc = Constants.NOTEQUAL
    material.stencil.funcRef = 1
    material.stencil.opStencilDepthPass = Constants.KEEP
    material.stencil.backOpStencilDepthPass = Constants.KEEP

    // Its width in clip space, which follows the size of the canvas.
    const width = new Vector2()
    function resize() {
        width.set(
            (2 * OUTLINE_WIDTH) / (canvas.clientWidth || 1),
            (2 * OUTLINE_WIDTH) / (canvas.clientHeight || 1),
        )
        material.setVector2('width', width)
    }
    resize()
    window.addEventListener('resize', resize)

    // The hull of each container, made the first time it is outlined.
    const hulls = new WeakMap<AssetContainer, Mesh[]>()
    const none: Mesh[] = []
    let outlined = none

    function hullsOf(container: AssetContainer) {
        let hull = hulls.get(container)
        if (!hull) {
            hull = createHulls(container, scene, material)
            hulls.set(container, hull)
        }
        return hull
    }

    return {
        // Outlines this container, and no other, or none.
        around(container: AssetContainer | undefined) {
            const next = container ? hullsOf(container) : none
            if (next === outlined) return
            for (const hull of outlined) hull.isVisible = false
            for (const hull of next) hull.isVisible = true
            outlined = next
        },
    }
}

// A hull for each mesh of this container, as its child, so that it moves with it: a skinned mesh
// shares its skeleton, so that it plays the same animation. The hulls are hidden until they are
// outlined, and are drawn after the meshes, which mark their pixels in the stencil buffer.
function createHulls(container: AssetContainer, scene: Scene, material: ShaderMaterial) {
    const meshes = container.meshes.filter(
        (mesh): mesh is Mesh =>
            mesh instanceof Mesh && mesh.getTotalVertices() > 0 && mesh.geometry !== null,
    )
    return meshes.map((mesh) => {
        const hull = new Mesh(`${mesh.name}_outline`, scene)
        const geometry = mesh.geometry!.copy(`${mesh.name}_outline`)
        geometry.applyToMesh(hull)
        hull.setVerticesData(VertexBuffer.NormalKind, smoothNormals(mesh))
        hull.skeleton = mesh.skeleton
        hull.numBoneInfluencers = mesh.numBoneInfluencers
        hull.sideOrientation = mesh.sideOrientation
        hull.parent = mesh
        hull.material = material
        // Its bounds would be posed on the CPU, which takes a long while without a JIT, as with
        // Hermes on iOS: it is as big as its mesh, so it is drawn when its mesh is.
        hull.alwaysSelectAsActiveMesh = true
        hull.isPickable = false
        hull.isVisible = false
        hull.renderingGroupId = 1
        const materials: (Material | null)[] =
            mesh.material && 'subMaterials' in mesh.material
                ? (mesh.material as { subMaterials: (Material | null)[] }).subMaterials
                : [mesh.material]
        for (const marked of materials) {
            if (!marked) continue
            marked.stencil.enabled = true
            marked.stencil.func = Constants.ALWAYS
            marked.stencil.backFunc = Constants.ALWAYS
            marked.stencil.funcRef = 1
            marked.stencil.opStencilDepthPass = Constants.REPLACE
            marked.stencil.backOpStencilDepthPass = Constants.REPLACE
        }
        // Kept in the container so switching models removes and restores the hulls with it.
        container.meshes.push(hull)
        container.geometries.push(geometry)
        return hull
    })
}

// Smooth normals for a hull mesh: the average of those of the faces around each point, also where
// the mesh has a vertex for each face, as on a sharp edge or a flat-shaded model like the fox.
// Pushed out along the normals of each face, the hull would split open at its edges.
function smoothNormals(mesh: Mesh) {
    const position = mesh.getVerticesData(VertexBuffer.PositionKind)
    if (!position) return new Float32Array(0)
    const index = mesh.getIndices()
    const vertexCount = position.length / 3
    const count = index ? index.length : vertexCount
    const vertex = (i: number) => (index ? index[i]! : i)
    // The vertices at the same point have one normal.
    const points = new Map<string, Vector3>()
    const key = (v: number) =>
        `${position[v * 3]!.toFixed(5)},${position[v * 3 + 1]!.toFixed(5)},${position[v * 3 + 2]!.toFixed(5)}`
    const a = new Vector3()
    const b = new Vector3()
    const c = new Vector3()
    const cb = new Vector3()
    const ab = new Vector3()
    for (let i = 0; i + 2 < count; i += 3) {
        const v0 = vertex(i)
        const v1 = vertex(i + 1)
        const v2 = vertex(i + 2)
        a.set(position[v0 * 3]!, position[v0 * 3 + 1]!, position[v0 * 3 + 2]!)
        b.set(position[v1 * 3]!, position[v1 * 3 + 1]!, position[v1 * 3 + 2]!)
        c.set(position[v2 * 3]!, position[v2 * 3 + 1]!, position[v2 * 3 + 2]!)
        // As big as the face, so that a big face weighs more than a small one.
        c.subtractToRef(b, cb)
        a.subtractToRef(b, ab)
        const face = Vector3.Cross(cb, ab)
        for (const v of [v0, v1, v2]) {
            const k = key(v)
            const normal = points.get(k)
            if (normal) normal.addInPlace(face)
            else points.set(k, face.clone())
        }
    }
    for (const normal of points.values()) {
        if (normal.lengthSquared() > 0) normal.normalize()
    }
    const normals = new Float32Array(position.length)
    for (let v = 0; v < vertexCount; v++) {
        const normal = points.get(key(v))
        if (!normal) continue
        normals[v * 3] = normal.x
        normals[v * 3 + 1] = normal.y
        normals[v * 3 + 2] = normal.z
    }
    return normals
}
