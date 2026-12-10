import { Canvas } from 'uno'
import {
    Assets,
    BindGroup,
    BrowserAdapter,
    Buffer,
    BufferUsage,
    Color,
    Container,
    DOMAdapter,
    Point,
    STENCIL_MODES,
    State,
    UniformGroup,
    WebGPURenderer,
    detectMp4,
    detectOgv,
    detectWebm,
    extensions,
    loadVideoTextures,
} from 'pixi.js'
import type { Attribute, Ticker } from 'pixi.js'
import {
    AmbientLight,
    Box,
    DirectionalLight,
    FlatMaterial,
    ForwardRenderPass,
    Geometry3D,
    Mesh3D,
    Model3D,
    Pass3D,
    Ray,
    Vector3,
    View3D,
    getAttributeData,
} from '@pixi/3d'
import type {
    Camera3D,
    Container3D,
    Mesh3DBatch,
    Mesh3DData,
    PassContext,
    RenderGraph,
    RenderSession,
    Scene3DSource,
    ShaderBit,
    ShaderBitTemplate,
} from '@pixi/3d'
import '@pixi/3d/webgpu'

import {
    CLICK_DISTANCE,
    LABEL_GAP,
    LIT,
    MODEL_SIZE,
    MODELS,
    OUTLINE_WIDTH,
    cached,
    events,
    type Model,
    type UIOptions,
} from './shared'

let renderer: WebGPURenderer | undefined
let stage: Container | undefined
let view: View3D | undefined
let controls: ReturnType<typeof createControls> | undefined
let models: ReturnType<typeof createModels> | undefined
let outline: ReturnType<typeof createOutline> | undefined

// Sets up the renderer, scene, camera and controls. Returns the canvas, device and context so the
// UI can draw onto the same canvas.
export async function init(): Promise<UIOptions> {
    const canvas = Canvas.init()
    // Pixi reads the user agent and resolves asset URLs against the document's base URL, which uno
    // does not have. uno cannot create canvas elements either, and Pixi only creates one to query
    // WebGL, which an OffscreenCanvas without it answers too.
    DOMAdapter.set({
        ...BrowserAdapter,
        createCanvas: (width, height) => new OffscreenCanvas(width ?? 0, height ?? 0),
        getNavigator: () => ({ userAgent: navigator.userAgent ?? '', gpu: navigator.gpu }),
        getBaseUrl: () => document.baseURI ?? 'uno://localhost/',
    })
    // uno has no workers, so textures decode with createImageBitmap on the JS thread.
    Assets.setPreferences({ preferWorkers: false })
    // The video loader and format detections test video elements, which uno does not have.
    extensions.remove(loadVideoTextures, detectMp4, detectOgv, detectWebm)
    // Pixi checks whether it renders to the screen with document.body.contains(), and uno has no
    // body. The canvas is the screen of the app, so it is the only node the body contains.
    document.body ??= { contains: (node: Node | null) => node === canvas } as unknown as HTMLElement

    // The browser extensions listen to DOM events uno does not have, so the renderer skips them,
    // and with them the lazy import of pixi3d's WebGPU backend, which is imported above.
    renderer = new WebGPURenderer()
    await renderer.init({
        canvas,
        width: canvas.clientWidth,
        height: canvas.clientHeight,
        resolution: devicePixelRatio,
        background: 0x252533,
        antialias: true,
        depth: true,
        skipExtensionImports: true,
    })

    outline = createOutline(canvas)
    stage = new Container()
    view = new View3D({
        width: canvas.clientWidth,
        height: canvas.clientHeight,
        toneMapping: 'none',
        passes: [outline.pass],
    })
    stage.addChild(view)

    // The lights of the three.js version, which applies no tone mapping. Its hemisphere light only
    // lights the diffuse, while a pixi3d environment is reflected too, so an ambient light stands
    // in for it, at its intensity of 2 times the linear average of 0xffffff and 0x444444.
    view.root.addChild(new AmbientLight({ intensity: 1.06 }))
    const sun = new DirectionalLight({ intensity: 2 })
    sun.position.set(2, 4, 3)
    sun.lookAt({ x: 0, y: 0, z: 0 })
    view.root.addChild(sun)

    view.root.addChild(createGrid(10, 20))

    view.camera.fov = 45
    view.camera.near = 0.1
    view.camera.far = 100

    controls = createControls(view.camera, canvas)

    const onCameraMove: Array<() => void> = []
    controls.onMove(() => onCameraMove.forEach((listener) => listener()))

    models = createModels(view, canvas, (listener) => onCameraMove.push(listener))

    window.addEventListener('resize', () => {
        const width = canvas.clientWidth
        const height = canvas.clientHeight
        renderer!.resize(width, height, devicePixelRatio)
        view!.setSize(width, height)
        outline!.resize()
        onCameraMove.forEach((listener) => listener())
    })

    return {
        canvas,
        device: renderer.gpu.device,
        context: canvas.getContext('webgpu')!,
    }
}

// Loads and shows the first model, the fox, so it is ready before the UI comes up.
export async function start() {
    await models!.show('fox')
    // Warm up the outline mask and hull pipelines while the splash is still up, so the first hover
    // or selection does not hitch compiling them.
    outline!.show(models!.shown!.model)
    renderer!.render({ container: stage! })
    outline!.show(undefined)
}

export function update(delta: number) {
    controls!.update(delta)
    models!.update(delta)
    outline!.show(models!.lit ? models!.shown?.model : undefined)
}

export function render() {
    renderer!.render({ container: stage! })
}

// Floor grid on the XZ plane with brighter center axes, drawn as unlit vertex-colored lines.
// @pixi/3d treats vertex colors as linear light and encodes them with 1/2.2 gamma at output, so
// the display hex colors are decoded to linear first.
function createGrid(size: number, divisions: number) {
    const half = size / 2
    const step = size / divisions
    const linear = (hex: string): [number, number, number] => {
        const c = new Color(hex)
        return [Math.pow(c.red, 2.2), Math.pow(c.green, 2.2), Math.pow(c.blue, 2.2)]
    }
    const center = linear('#5a6273')
    const line = linear('#363c48')
    const lineCount = (divisions + 1) * 2
    const positions = new Float32Array(lineCount * 2 * 3)
    const colors = new Float32Array(lineCount * 2 * 4)
    let vertex = 0
    const segment = (
        x0: number,
        z0: number,
        x1: number,
        z1: number,
        color: [number, number, number],
    ) => {
        const p = vertex * 3
        positions[p] = x0
        positions[p + 2] = z0
        positions[p + 3] = x1
        positions[p + 5] = z1
        const c = vertex * 4
        colors[c] = colors[c + 4] = color[0]
        colors[c + 1] = colors[c + 5] = color[1]
        colors[c + 2] = colors[c + 6] = color[2]
        colors[c + 3] = colors[c + 7] = 1
        vertex += 2
    }
    for (let i = 0; i <= divisions; i++) {
        const k = -half + i * step
        const color = i === divisions / 2 ? center : line
        segment(-half, k, half, k, color)
        segment(k, -half, k, half, color)
    }
    const material = new FlatMaterial({ vertexColors: true })
    return new Mesh3D({
        geometry: new Geometry3D({ positions, colors, topology: 'line-list' }),
        material,
        castShadow: false,
        receiveShadow: false,
    })
}

// Orbit, zoom and pan controls with damping: left drag or one finger orbits, right drag or two
// fingers pan, and the wheel or pinching zooms.
function createControls(camera: Camera3D, canvas: HTMLCanvasElement) {
    if (canvas.style) canvas.style.touchAction = 'none'
    canvas.addEventListener('contextmenu', (event) => event.preventDefault())

    const INERTIA = 0.9
    const MIN_RADIUS = 0.5
    const MIN_PHI = 0.01
    const MAX_PHI = Math.PI - MIN_PHI
    const EPSILON = 1e-5

    const target = new Vector3(0, 0.75, 0)
    const offset = new Vector3(0, 1.5 - target.y, 4 - target.z)
    let radius = offset.magnitude()
    let theta = Math.atan2(offset.x, offset.z)
    let phi = Math.acos(Math.max(-1, Math.min(1, offset.y / radius)))

    let vTheta = 0
    let vPhi = 0
    let vRadius = 0
    let vPanX = 0
    let vPanY = 0

    function applyCamera() {
        const sinPhi = Math.sin(phi)
        camera.position.set(
            target.x + radius * sinPhi * Math.sin(theta),
            target.y + radius * Math.cos(phi),
            target.z + radius * sinPhi * Math.cos(theta),
        )
        camera.lookAt(target)
    }
    applyCamera()

    const pointers = new Map<number, { x: number; y: number }>()
    let panning = false

    canvas.addEventListener('pointerdown', (event: PointerEvent) => {
        pointers.set(event.pointerId, { x: event.offsetX, y: event.offsetY })
        panning = pointers.size === 2 || event.button === 2 || event.button === 1
    })

    canvas.addEventListener('pointermove', (event: PointerEvent) => {
        const prev = pointers.get(event.pointerId)
        if (!prev) return
        const next = { x: event.offsetX, y: event.offsetY }

        if (pointers.size === 1) {
            const dx = next.x - prev.x
            const dy = next.y - prev.y
            if (panning) {
                vPanX += dx
                vPanY += dy
            } else {
                vTheta -= dx * 0.008
                vPhi -= dy * 0.008
            }
            prev.x = next.x
            prev.y = next.y
        } else if (pointers.size === 2) {
            const [a, b] = Array.from(pointers.values())
            const prevMidX = (a.x + b.x) / 2
            const prevMidY = (a.y + b.y) / 2
            const prevDist = Math.hypot(a.x - b.x, a.y - b.y)
            prev.x = next.x
            prev.y = next.y
            const [na, nb] = Array.from(pointers.values())
            const nextMidX = (na.x + nb.x) / 2
            const nextMidY = (na.y + nb.y) / 2
            const nextDist = Math.hypot(na.x - nb.x, na.y - nb.y)
            vPanX += nextMidX - prevMidX
            vPanY += nextMidY - prevMidY
            if (prevDist > 0) vRadius -= ((nextDist - prevDist) / prevDist) * radius * 0.5
        }
    })

    const release = (event: PointerEvent) => {
        pointers.delete(event.pointerId)
        if (pointers.size === 0) panning = false
    }
    canvas.addEventListener('pointerup', release)
    canvas.addEventListener('pointercancel', release)

    canvas.addEventListener(
        'wheel',
        (event: WheelEvent) => {
            event.preventDefault()
            vRadius += event.deltaY * 0.0012 * radius
        },
        { passive: false },
    )

    const listeners: Array<() => void> = []

    return {
        onMove(listener: () => void) {
            listeners.push(listener)
        },
        update(delta: number) {
            const moved =
                Math.abs(vTheta) > EPSILON ||
                Math.abs(vPhi) > EPSILON ||
                Math.abs(vRadius) > EPSILON ||
                Math.abs(vPanX) > EPSILON ||
                Math.abs(vPanY) > EPSILON
            if (!moved) return

            const damping = Math.pow(INERTIA, delta * 60)
            const step = 1 - damping

            theta += vTheta * step
            phi = Math.max(MIN_PHI, Math.min(MAX_PHI, phi + vPhi * step))
            radius = Math.max(MIN_RADIUS, radius + vRadius * step)

            if (Math.abs(vPanX) > EPSILON || Math.abs(vPanY) > EPSILON) {
                const panScale =
                    (2 * radius * Math.tan((camera.fov * Math.PI) / 360)) /
                    Math.max(1, canvas.clientHeight)
                const dx = vPanX * step * panScale
                const dy = vPanY * step * panScale
                const sinTheta = Math.sin(theta)
                const cosTheta = Math.cos(theta)
                const sinPhi = Math.sin(phi)
                const cosPhi = Math.cos(phi)
                // Camera right = (cosTheta, 0, -sinTheta)
                // Camera up    = (-cosPhi * sinTheta, sinPhi, -cosPhi * cosTheta)
                target.x += -cosTheta * dx - cosPhi * sinTheta * dy
                target.y += sinPhi * dy
                target.z += sinTheta * dx - cosPhi * cosTheta * dy
            }

            vTheta *= damping
            vPhi *= damping
            vRadius *= damping
            vPanX *= damping
            vPanY *= damping

            applyCamera()
            listeners.forEach((listener) => listener())
        },
    }
}

// Loads the models on demand and keeps them cached so switching back to one does not load it again,
// drives the animation of the one shown, tells the UI where its top is on the screen, and tracks
// whether the pointer lights it up.
function createModels(
    view: View3D,
    canvas: HTMLCanvasElement,
    onCameraMove: (listener: () => void) => void,
) {
    interface Loaded {
        model: Model
        root: Model3D
        box: Box
    }

    // glTF asks for flat normals when a mesh has none, like the fox, but pixi3d lights it with a
    // constant normal, so its faces do not show.
    function withFlatNormals(geometry: Geometry3D) {
        if (geometry.attributes.aNormal) return geometry
        const positions = getAttributeData(geometry, 'aPosition', 3)
        const normals = new Float32Array(positions.length)
        const a = new Vector3()
        const b = new Vector3()
        const c = new Vector3()
        const indices = geometry.indexBuffer?.data
        if (indices && indices.length !== positions.length / 3) {
            for (let i = 0; i < indices.length; i += 3) {
                const i0 = indices[i]! * 3
                const i1 = indices[i + 1]! * 3
                const i2 = indices[i + 2]! * 3
                a.fromArray(positions, i0)
                b.fromArray(positions, i1).subtract(a)
                c.fromArray(positions, i2).subtract(a)
                b.cross(c)
                normals[i0]! += b.x
                normals[i0 + 1]! += b.y
                normals[i0 + 2]! += b.z
                normals[i1]! += b.x
                normals[i1 + 1]! += b.y
                normals[i1 + 2]! += b.z
                normals[i2]! += b.x
                normals[i2 + 1]! += b.y
                normals[i2 + 2]! += b.z
            }
            for (let i = 0; i < normals.length; i += 3) {
                a.fromArray(normals, i).normalize().toArray(normals, i)
            }
        } else {
            for (let i = 0; i < positions.length; i += 9) {
                a.fromArray(positions, i)
                b.fromArray(positions, i + 3).subtract(a)
                c.fromArray(positions, i + 6).subtract(a)
                b.cross(c).normalize()
                b.toArray(normals, i)
                b.toArray(normals, i + 3)
                b.toArray(normals, i + 6)
            }
        }
        return new Geometry3D({
            attributes: {
                ...geometry.attributes,
                aNormal: {
                    buffer: new Buffer({
                        data: normals,
                        usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
                    }),
                    format: 'float32x3',
                    stride: 12,
                    offset: 0,
                },
            },
            indices: geometry.indexBuffer,
            indexCount: geometry.indexCount,
            topology: geometry.topology,
            bounds3D: geometry.bounds3D,
        })
    }

    // Scales the model so its longest side is MODEL_SIZE, centers it on X and Z, and rests its base
    // on the floor. Returns the world-space box around it in that pose.
    function place(model: Model3D) {
        const local = model.getLocalBounds()
        const size = local.getSize()
        const scale = MODEL_SIZE / Math.max(size.x, size.y, size.z)
        const center = local.getCenter()
        const px = -center.x * scale
        const py = -local.min.y * scale
        const pz = -center.z * scale
        model.scale.set(scale)
        model.position.set(px, py, pz)
        return new Box(
            new Vector3(
                local.min.x * scale + px,
                local.min.y * scale + py,
                local.min.z * scale + pz,
            ),
            new Vector3(
                local.max.x * scale + px,
                local.max.y * scale + py,
                local.max.z * scale + pz,
            ),
        )
    }

    // Each model is loaded once, and again only when it failed.
    const load = cached(async (model): Promise<Loaded> => {
        const { url, animation } = MODELS[model]
        let source: Scene3DSource
        try {
            source = await Assets.load<Scene3DSource>(url)
        } catch (error) {
            Assets.cache.remove(url)
            throw error
        }
        for (let i = 0; i < source.geometries.length; i++) {
            source.geometries[i] = source.geometries[i]!.map(withFlatNormals)
        }
        const root = new Model3D({
            source,
            autoUpdate: false,
            castShadow: false,
            receiveShadow: false,
        })
        const box = place(root)
        if (root.player?.getAnimation(animation)) root.player.play(animation)
        return { model, root, box }
    })

    let shown: Loaded | undefined
    let paused = false

    // Shows a model in place of the one shown, loading it the first time. It rejects when the model
    // could not be loaded, so that it can be tried again.
    async function show(model: Model) {
        const next = await load(model)
        if (shown) view.root.removeChild(shown.root)
        view.root.addChild(next.root)
        shown = next
        console.log(`[pixi3d] rendering the ${model}`)
        events.emit('WORLD_SHOWN', { model })
        moveLabel()
    }

    // Where the top of the model is on the screen, for the label of the UI over it. It changes
    // only when the camera moves, the canvas resizes, or another model is shown: the box around the
    // model is that of the pose it was loaded with, so its animation does not move it.
    const labelPoint = new Vector3()
    const projected = new Point()
    function moveLabel() {
        if (!shown) return
        labelPoint.set(0, shown.box.max.y + LABEL_GAP, 0)
        const top = view.worldToScreen(labelPoint, projected)
        if (!top) return events.emit('WORLD_LABEL_MOVED', { top: undefined })
        events.emit('WORLD_LABEL_MOVED', { top: { x: top.x, y: top.y } })
    }
    onCameraMove(moveLabel)

    events.on('UI_SHOW', ({ model }) => {
        show(model).catch((error) => events.emit('WORLD_SHOW_FAILED', { model, error }))
    })
    events.on('UI_PAUSE', () => (paused = true))
    events.on('UI_PLAY', () => (paused = false))

    // Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on
    // its triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long
    // while without a JIT, as with Hermes on iOS.
    const screenPoint = new Point()
    const ray = new Ray()
    const selection = createSelection(canvas, (x, y) => {
        if (!shown) return false
        screenPoint.set(x, y)
        return view.screenToRay(screenPoint, ray).intersectsBox(shown.box)
    })

    const ticker = { deltaMS: 0 } as Ticker

    return {
        get shown() {
            return shown ? { model: shown.root } : undefined
        },
        // Whether the model is lit, as WORLD_LIT last said.
        get lit() {
            return selection.lit
        },
        show,
        // The animation of the model goes on, unless paused, and WORLD_LIT tells when the model
        // lights up or is no longer lit.
        update(delta: number) {
            if (shown && !paused && shown.root.player) {
                ticker.deltaMS = delta * 1000
                shown.root.player.update(ticker)
            }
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

const OUTLINE_MASK_PASS = 'outlineMask'
const OUTLINE_HULL_PASS = 'outlineHull'

const outlineMaskTemplate: ShaderBitTemplate = {
    bindGroups: [{ name: 'global', ubo: true }, 'camera'],
    gpu: /* wgsl */ `
{{header}}
{{vertexHeader}}

@vertex
fn mainVertex(
    input: VertexInput,
    @builtin(instance_index) ii: u32,
    @builtin(vertex_index) vid: u32
) -> VertexOutput {
    var output: VertexOutput;

    var position: vec4<f32>;
    var normal = vec3<f32>(0.0);
    var tangent = vec3<f32>(0.0);

    let renderable = uRenderableStorage[uRenderableInstanceStorage[ii].id];
    let batchWorldMatrix = uRenderableStorage[0].transform;
    var modelMatrix = batchWorldMatrix * renderable.transform;

    {{vertexInput}}

    let worldPosition = modelMatrix * position;
    output.position = camera.uViewProjectionMatrix * worldPosition;

    {{vertexEnd}}

    return output;
}

@fragment
fn mainFragment(input: FragmentInput) -> @location(0) vec4<f32> {
    return vec4<f32>(0.0);
}
`,
}

const outlineHullTemplate: ShaderBitTemplate = {
    bindGroups: [{ name: 'global', ubo: true }, 'camera', 'outline'],
    gpu: /* wgsl */ `
{{header}}
{{vertexHeader}}

@vertex
fn mainVertex(
    input: VertexInput,
    @builtin(instance_index) ii: u32,
    @builtin(vertex_index) vid: u32
) -> VertexOutput {
    var output: VertexOutput;

    var position: vec4<f32>;
    var normal = input.aNormal;
    var tangent = vec3<f32>(0.0);

    let renderable = uRenderableStorage[uRenderableInstanceStorage[ii].id];
    let batchWorldMatrix = uRenderableStorage[0].transform;
    var modelMatrix = batchWorldMatrix * renderable.transform;

    {{vertexInput}}

    let worldPosition = modelMatrix * position;
    let modelMatrix3 = mat3x3<f32>(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
    let normalScale = 1.0 / vec3<f32>(
        dot(modelMatrix3[0], modelMatrix3[0]),
        dot(modelMatrix3[1], modelMatrix3[1]),
        dot(modelMatrix3[2], modelMatrix3[2])
    );
    let worldNormal = modelMatrix3 * (normal * normalScale);
    let viewNormal = (camera.uViewMatrix * vec4<f32>(worldNormal, 0.0)).xyz;
    let clipNormal = (camera.uProjectionMatrix * vec4<f32>(viewNormal, 0.0)).xy;
    let len = length(clipNormal);
    let offset = select(vec2<f32>(0.0), (clipNormal / len) * outline.uOutlineWidth, len > 1e-6);

    var clip = camera.uViewProjectionMatrix * worldPosition;
    clip = vec4<f32>(clip.xy + offset * clip.w, clip.z, clip.w);
    output.position = clip;

    {{vertexEnd}}

    return output;
}

@fragment
fn mainFragment(input: FragmentInput) -> @location(0) vec4<f32> {
    return vec4<f32>(OUTLINE_R, OUTLINE_G, OUTLINE_B, 1.0);
}
`,
}

// Stamps the lit model's silhouette into the stencil buffer without writing color or depth.
class OutlineMaskPass extends ForwardRenderPass {
    constructor(renderer: WebGPURenderer) {
        const state = new State()
        state.depthTest = false
        state.depthMask = false
        state.culling = false
        state.blend = false
        super({
            renderer,
            name: OUTLINE_MASK_PASS,
            sort: 'key',
            cache: 'never',
            descriptor: {
                shaderDescriptor: {
                    bitsGpu: [],
                    template: outlineMaskTemplate,
                },
                state,
            },
        })
    }

    override render(session: RenderSession): void {
        const renderer = session.renderer as WebGPURenderer
        renderer.colorMask.setMask(0)
        renderer.stencil.setStencilMode(STENCIL_MODES.RENDERING_MASK_ADD, 0)
        super.render(session)
        renderer.colorMask.setMask(0xf)
        renderer.stencil.setStencilMode(STENCIL_MODES.DISABLED, 0)
    }
}

// Draws the extruded back-facing hull only where the stencil buffer was not stamped by the model.
class OutlineHullPass extends ForwardRenderPass {
    private readonly _outlineBindGroup: BindGroup

    constructor(renderer: WebGPURenderer, outlineBit: ShaderBit, outlineBindGroup: BindGroup) {
        const state = new State()
        state.depthTest = true
        state.depthMask = true
        state.culling = true
        state.clockwiseFrontFace = true
        state.blend = false
        super({
            renderer,
            name: OUTLINE_HULL_PASS,
            sort: 'key',
            cache: 'never',
            descriptor: {
                shaderDescriptor: {
                    bitsGpu: [outlineBit],
                    template: outlineHullTemplate,
                },
                state,
            },
        })
        this._outlineBindGroup = outlineBindGroup
    }

    override onRenderableDirty(item: Mesh3DData, batch: Mesh3DBatch, rebuildsLists: boolean): void {
        super.onRenderableDirty(item, batch, rebuildsLists)
        const cache = item._passCache[this.bit]
        if (cache) cache.shader.groups[2] = this._outlineBindGroup
    }

    override render(session: RenderSession): void {
        const renderer = session.renderer as WebGPURenderer
        renderer.stencil.setStencilMode(STENCIL_MODES.MASK_ACTIVE, 0)
        super.render(session)
        renderer.stencil.setStencilMode(STENCIL_MODES.DISABLED, 0)
    }
}

class OutlinePass extends Pass3D {
    override readonly stage = 'afterOpaque' as const
    private readonly _outlineBit: ShaderBit
    private readonly _outlineBindGroup: BindGroup

    constructor(outlineBit: ShaderBit, outlineBindGroup: BindGroup) {
        super()
        this._outlineBit = outlineBit
        this._outlineBindGroup = outlineBindGroup
    }

    override build(graph: RenderGraph, ctx: PassContext): void {
        const renderer = ctx.renderer as WebGPURenderer
        graph.addPass(new OutlineMaskPass(renderer))
        graph.addPass(new OutlineHullPass(renderer, this._outlineBit, this._outlineBindGroup))
    }
}

// The outline of a lit model, of the color of its label: an inverted hull, a copy of each of its
// meshes that shows only its back faces, pushed out along the normals by the same pixels all
// around, so that it peeks out behind the edges of the model. The model marks its pixels in the
// stencil buffer, and the hull is drawn after it, only on the pixels that are not marked: around
// the model, and not where one of its parts is in front of another. It is one more draw of the
// model, with no pass over the whole screen.
function createOutline(canvas: HTMLCanvasElement) {
    const litColor = new Color(LIT)
    const widthData = new Float32Array(2)
    const outlineUniforms = new UniformGroup({
        uOutlineWidth: { value: widthData, type: 'vec2<f32>' },
    })
    const outlineBindGroup = new BindGroup({ outline: outlineUniforms })
    const outlineBit: ShaderBit = {
        name: 'outlineHull',
        attributes: { aNormal: 'float32x3' },
        bindings: { outline: { uOutlineWidth: 'vec2<f32>' } },
        overrideDefs: {
            OUTLINE_R: { type: 'f32', default: litColor.red },
            OUTLINE_G: { type: 'f32', default: litColor.green },
            OUTLINE_B: { type: 'f32', default: litColor.blue },
        },
    }
    const pass = new OutlinePass(outlineBit, outlineBindGroup)

    // Placeholder material for hull meshes: disabled on the opaque pass so they draw only in
    // OutlineHullPass.
    const hullMaterial = new FlatMaterial()
    hullMaterial.disablePass('opaque')

    function resize() {
        widthData[0] = (2 * OUTLINE_WIDTH) / Math.max(1, canvas.clientWidth)
        widthData[1] = (2 * OUTLINE_WIDTH) / Math.max(1, canvas.clientHeight)
        outlineUniforms.update()
    }
    resize()

    // Averages the face normals at each position of the mesh, so hard edges (as on the fox) stay
    // closed when pushed out, instead of splitting apart.
    function smoothHullGeometry(geometry: Geometry3D) {
        const positions = getAttributeData(geometry, 'aPosition', 3)
        const count = positions.length / 3
        const indices = geometry.indexBuffer?.data
        const triCount = indices ? indices.length : count
        const sums = new Map<string, Vector3>()
        const keys = new Array<string>(count)
        for (let i = 0; i < count; i++) {
            const key =
                `${Math.round(positions[i * 3]! * 1e4)},` +
                `${Math.round(positions[i * 3 + 1]! * 1e4)},` +
                `${Math.round(positions[i * 3 + 2]! * 1e4)}`
            keys[i] = key
            if (!sums.has(key)) sums.set(key, new Vector3())
        }
        const a = new Vector3()
        const b = new Vector3()
        const c = new Vector3()
        for (let i = 0; i < triCount; i += 3) {
            const i0 = indices ? indices[i]! : i
            const i1 = indices ? indices[i + 1]! : i + 1
            const i2 = indices ? indices[i + 2]! : i + 2
            a.fromArray(positions, i0 * 3)
            b.fromArray(positions, i1 * 3).subtract(a)
            c.fromArray(positions, i2 * 3).subtract(a)
            b.cross(c)
            sums.get(keys[i0]!)!.add(b)
            sums.get(keys[i1]!)!.add(b)
            sums.get(keys[i2]!)!.add(b)
        }
        for (const n of sums.values()) n.normalize()
        const normals = new Float32Array(positions.length)
        for (let i = 0; i < count; i++) {
            sums.get(keys[i]!)!.toArray(normals, i * 3)
        }
        const attributes: Record<string, Attribute> = {
            aPosition: geometry.attributes.aPosition!,
            aNormal: {
                buffer: new Buffer({
                    data: normals,
                    usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
                }),
                format: 'float32x3',
                stride: 12,
                offset: 0,
            },
        }
        if (geometry.attributes.aJoints) attributes.aJoints = geometry.attributes.aJoints
        if (geometry.attributes.aWeights) attributes.aWeights = geometry.attributes.aWeights
        return new Geometry3D({
            attributes,
            indices: geometry.indexBuffer,
            indexCount: geometry.indexCount,
            topology: geometry.topology,
            bounds3D: geometry.bounds3D,
        })
    }

    // Builds the hull once per model: one sibling mesh per mesh of the model, sharing its skeleton
    // so it follows its animation.
    interface Rig {
        meshes: Mesh3D[]
        hulls: Mesh3D[]
    }
    const rigs = new WeakMap<Container3D, Rig>()
    function rigFor(root: Container3D): Rig {
        const cachedRig = rigs.get(root)
        if (cachedRig) return cachedRig
        const meshes: Mesh3D[] = []
        root.traverse((node) => {
            if (node instanceof Mesh3D) meshes.push(node)
        })
        const hulls: Mesh3D[] = []
        for (const mesh of meshes) {
            const hull = new Mesh3D({
                geometry: smoothHullGeometry(mesh.geometry),
                material: hullMaterial,
                skeleton: mesh.skeleton,
                castShadow: false,
                receiveShadow: false,
            })
            mesh.addChild(hull)
            hulls.push(hull)
        }
        const rig = { meshes, hulls }
        rigs.set(root, rig)
        return rig
    }

    function setOutlined(root: Container3D, enabled: boolean) {
        const { meshes, hulls } = rigFor(root)
        for (const mesh of meshes) {
            if (enabled) mesh.enablePass(OUTLINE_MASK_PASS)
            else mesh.disablePass(OUTLINE_MASK_PASS)
        }
        for (const hull of hulls) {
            if (enabled) hull.enablePass(OUTLINE_HULL_PASS)
            else hull.disablePass(OUTLINE_HULL_PASS)
        }
    }

    let outlined: Container3D | undefined

    return {
        pass,
        resize,
        // Outlines this model, or none.
        show(root: Container3D | undefined) {
            if (root === outlined) return
            if (outlined) setOutlined(outlined, false)
            if (root) setOutlined(root, true)
            outlined = root
        },
    }
}
