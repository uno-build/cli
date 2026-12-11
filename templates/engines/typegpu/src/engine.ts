import { Canvas } from 'uno'
import UITypeGPU, { createTypeGPUMaterial } from 'uno/ui/UITypeGPU'
import * as cameras from '@typegpu/kit/cameras'
import * as frames from '@typegpu/kit/frames'
import * as gltf from '@typegpu/kit/gltf'
import * as instances from '@typegpu/kit/instances'
import * as lighting from '@typegpu/kit/lighting'
import * as meshPool from '@typegpu/kit/meshPool'
import * as passes from '@typegpu/kit/passes'
import * as poses from '@typegpu/kit/poses'
import * as shading from '@typegpu/kit/shading'
import * as targets from '@typegpu/kit/targets'
import * as web from '@typegpu/kit/web'
import tgpu, { d, std, type TgpuRoot } from 'typegpu'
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

// A model in the scene: its name, its pooled meshes and instance, its GPU pose animator and pose
// (if skinned), the names of its animations and of the one playing, its elapsed animation time,
// its outline drawings and the world-space box around it.
type Loaded = {
    model: Model
    drawn: passes.Drawn
    outlineMask: passes.Drawn
    outlineHull: passes.Drawn
    poses: poses.Poses | undefined
    pose: poses.Id | undefined
    animations: string[]
    animation: string | undefined
    time: number
    box: Box
}

// The UI plane in the scene: where it is, its rotation as the columns of a 3 by 3 matrix, its size,
// whether it shows, and its drawing.
type WorldPlane = {
    plane: { setTransform(matrix: ArrayLike<number>): void }
    position: Vec3Tuple
    basis: number[]
    width: number
    height: number
    visible: boolean
    drawn: passes.Drawn
}

let world: World | undefined
let models: Models | undefined

// Initializes TypeGPU, the surface, camera, native orbit controls, lighting, grid, model loader
// and pointer selection, returning the canvas, context, device and world-space UI factory that the
// UI draws with too.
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

// Compiles the base scene pipelines, loads and shows the first model (compiling its model, pose
// and outline pipelines upfront so the first hover or select does not pause).
export async function start() {
    await world!.initAsync()
    await models!.show('fox')
}

// Advances the model animation clock, pointer selection and orbit camera damping.
export function update(delta: number) {
    models!.update(delta)
    world!.update(delta)
}

// Renders the scene, with an outline around the shown model while it is lit.
export function render() {
    world!.render(models!.shown, models!.lit)
}

// Parses a #RRGGBB hex color into normalized RGBA floats.
function hexRgba(hex: string): [number, number, number, number] {
    const value = parseInt(hex.slice(1), 16)
    return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, 1]
}

// Converts one sRGB channel in [0, 1] to linear light.
function srgbChannelToLinear(c: number) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

// Parses a #RRGGBB hex color into linear RGB floats for physically-based lighting.
function hexLinearRgb(hex: string): Vec3Tuple {
    const [r, g, b] = hexRgba(hex)
    return [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)]
}

const INV_GAMMA = 1 / 2.4

// Encodes linear scene light into sRGB for direct MSAA resolve into the canvas format.
function linearToSrgb(linear: d.v3f) {
    'use gpu'
    const c = std.max(linear, d.vec3f(0))
    const low = std.mul(c, 12.92)
    const safe = std.max(c, d.vec3f(0.0031308))
    const high = std.sub(std.mul(std.pow(safe, d.vec3f(INV_GAMMA)), 1.055), d.vec3f(0.055))
    return std.select(low, high, std.gt(c, d.vec3f(0.0031308)))
}

function shadeSrgb(material: shading.Material, point: shading.Point) {
    'use gpu'
    return linearToSrgb(shading.shade(material, point))
}

const SkinnedModel = instances.define('Model', {
    host: { pose: d.u32 },
    pose: (model) => {
        'use gpu'
        return model.pose
    },
})

// A canvas surface for @typegpu/kit that works on both web and native uno (where ResizeObserver
// is not defined): sizes the drawing buffer from clientWidth/clientHeight and devicePixelRatio.
function createSurface(root: TgpuRoot, canvas: HTMLCanvasElement) {
    const format = navigator.gpu.getPreferredCanvasFormat()
    const context = root.configureContext({ canvas, format, alphaMode: 'opaque' })
    const maxSize = root.device.limits.maxTextureDimension2D
    const clamp = (size: number) => Math.max(1, Math.min(maxSize, Math.round(size)))

    let width = 1
    let height = 1
    let pixelRatio = 1
    function resize() {
        pixelRatio = devicePixelRatio || 1
        width = clamp(canvas.clientWidth * pixelRatio)
        height = clamp(canvas.clientHeight * pixelRatio)
        if (canvas.width !== width) canvas.width = width
        if (canvas.height !== height) canvas.height = height
    }
    resize()

    let texture: GPUTexture | undefined
    let currentView: GPUTextureView | undefined
    const destroy = () => context.unconfigure()

    return {
        context,
        format,
        get width() {
            return width
        },
        get height() {
            return height
        },
        get pixelRatio() {
            return pixelRatio
        },
        resize,
        view() {
            const next = context.getCurrentTexture()
            if (next !== texture) {
                texture = next
                currentView = next.createView()
            }
            return currentView!
        },
        destroy,
        [Symbol.dispose]: destroy,
    } satisfies targets.Surface & { readonly context: GPUCanvasContext; resize(): void }
}

// Where the models stand and how they are drawn: the canvas and TypeGPU root, with the context
// and device that the UI draws with too; MSAA color and depth-stencil targets resolving directly
// to the canvas; hemisphere + directional lighting and a grid floor; and the kit's orbit camera
// with native damping and pointer controls.
async function createWorld() {
    const canvas = Canvas.init()
    const root = await tgpu.init()
    const surface = createSurface(root, canvas)

    const BASE_FOV = Math.PI / 4
    const MIN_ASPECT = 0.7
    const BASE_HALF_TAN = Math.tan(BASE_FOV / 2)
    // Keep horizontal framing constant on tall portrait screens (e.g. 19.5:9 / 20:9 phones) so the
    // character and side panel never clip off the left/right edges.
    const fitFov = () => {
        const aspect = canvas.clientWidth / (canvas.clientHeight || 1)
        return aspect < MIN_ASPECT ? 2 * Math.atan(BASE_HALF_TAN * (MIN_ASPECT / aspect)) : BASE_FOV
    }

    // Hero 3/4 view: from (-2.85, 1.3, 3.94), it frames the character on the left and its
    // world-space inspector on the right, turning around a point toward the side panel so that both
    // frame cleanly.
    const target: Vec3Tuple = [0.86, 0.68, -0.06]
    const [dx, dy, dz] = [-2.85 - target[0], 1.3 - target[1], 3.94 - target[2]]
    const distance = Math.hypot(dx, dy, dz)
    const camera = cameras.orbit(root, {
        size: surface,
        target,
        yaw: Math.atan2(dx, dz),
        pitch: Math.asin(dy / distance),
        distance,
        fov: fitFov(),
        near: 0.1,
        far: 100,
        distanceRange: [0.5, 50],
    })

    // Dragging turns the camera around the model, right drag or two fingers pan, pinching or the
    // wheel zooms, and cameras.orbit damps the motion after letting go.
    const attachControls = () => web.orbitControls(camera, canvas, { pan: true })
    let controls = attachControls()

    // Matches the three.js lighting (HemisphereLight(0xffffff, 0x444444, 2) + DirectionalLight(2)
    // at (2, 4, 3)): @typegpu/kit omits the 1/PI factor in diffuse lobes, so intensities scale by
    // 1/PI and skyReflection stays 0 for diffuse-only hemisphere fill.
    const light = lighting.create(root, {
        settings: {
            sunDirection: [2, 4, 3],
            sunColor: [1, 1, 1],
            sunIntensity: 2 / Math.PI,
            skyTop: [1, 1, 1],
            skyBottom: hexLinearRgb('#444444'),
            skyIntensity: 2 / Math.PI,
            skyReflection: 0,
        },
    })

    const screen = targets.create(root, surface, {
        color: { format: surface.format, samples: 4 },
        depth: { format: 'depth24plus-stencil8', samples: 4 },
    })
    screen.fit()

    const scene = passes
        .create(
            root,
            screen,
            { color: passes.color, depth: passes.depth },
            {
                clear: hexRgba('#252533'),
                resolve: { color: surface },
            },
        )
        .pipe(camera.inject())
        .beneath(light.inject())

    const grid = scene.add(createGridDrawing())

    // What listens to the camera, told when it moves, while dragged or slowing down after, and when
    // the canvas resizes.
    const cameraListeners = new Set<() => void>()
    const cameraMoved = () => cameraListeners.forEach((listener) => listener())
    const seen = {
        yaw: camera.pose.yaw,
        pitch: camera.pose.pitch,
        distance: camera.pose.distance,
        fov: camera.pose.fov,
        tx: camera.pose.target[0],
        ty: camera.pose.target[1],
        tz: camera.pose.target[2],
        aspect: camera.aspect,
    }

    function syncCamera() {
        const p = camera.pose
        if (
            p.yaw === seen.yaw &&
            p.pitch === seen.pitch &&
            p.distance === seen.distance &&
            p.fov === seen.fov &&
            p.target[0] === seen.tx &&
            p.target[1] === seen.ty &&
            p.target[2] === seen.tz &&
            camera.aspect === seen.aspect
        ) {
            return false
        }
        seen.yaw = p.yaw
        seen.pitch = p.pitch
        seen.distance = p.distance
        seen.fov = p.fov
        seen.tx = p.target[0]
        seen.ty = p.target[1]
        seen.tz = p.target[2]
        seen.aspect = camera.aspect
        return true
    }

    function resize() {
        surface.resize()
        camera.goal.fov = fitFov()
        camera.update(0)
        syncCamera()
        cameraMoved()
    }
    window.addEventListener('resize', resize)

    let activeModel: Loaded | undefined
    let outlineActive = false
    let elapsed = 0
    let worldPlane: WorldPlane | undefined

    // Mounts a world-space UI plane beside the model, angled toward the hero 3/4 camera.
    async function createWorldUI({
        resources,
        textureWidth,
        textureHeight,
        worldWidth,
        worldHeight,
    }: WorldUIOptions): Promise<WorldUI> {
        const { ui, plane } = await UITypeGPU.create({
            root,
            resources,
            texture_width: textureWidth,
            texture_height: textureHeight,
            world_width: worldWidth,
            world_height: worldHeight,
            // Unlit, and in sRGB as the scene writes it, which encodes its light by hand.
            createMaterial: ({ texture }) => createTypeGPUMaterial(root, texture, 'srgb'),
        })
        // Drawn after the model and its outline, blending over them without writing depth.
        const drawn = scene.add(plane.drawing)
        await drawn.initAsync()
        // Turned -0.95 around Y.
        const c = Math.cos(-0.95)
        const s = Math.sin(-0.95)
        const home = { position: [1.8, worldHeight / 2, 0.09], basis: [c, 0, -s, 0, 1, 0, s, 0, c] }
        const placed: WorldPlane = {
            plane,
            position: [...home.position] as Vec3Tuple,
            basis: [...home.basis],
            width: worldWidth,
            height: worldHeight,
            visible: false,
            drawn,
        }
        place(placed)
        worldPlane = placed
        return {
            ui,
            setVisible(visible: boolean) {
                placed.visible = visible
                // Opened again, it is back where it started, wherever it was dragged.
                if (visible) {
                    placed.position = [...home.position] as Vec3Tuple
                    placed.basis = [...home.basis]
                    place(placed)
                }
                // Detach the camera while hidden so raycasts skip the invisible panel.
                ui.setCamera((visible ? camera : null) as unknown as typeof camera)
            },
            startDrag: (pointer, end) => dragPlane(placed, pointer, end),
        }
    }

    // The ray under these client pixels, from the eye.
    function rayAt(clientX: number, clientY: number, out: cameras.CpuRay<Vec3Tuple>) {
        const rect = canvas.getBoundingClientRect()
        camera.rayAt((clientX - rect.left) / rect.width, (clientY - rect.top) / rect.height, out)
        return out
    }

    // Moves the plane like a window: grabbed, it turns to face the camera, parallel to it, with the
    // point grabbed still under the pointer, and follows the pointer on that plane; the controls stop
    // turning the camera until the pointer goes up.
    const dragRay: cameras.CpuRay<Vec3Tuple> = { origin: [0, 0, 0], direction: [0, 0, 0] }
    function dragPlane(
        placed: WorldPlane,
        { pointerId, clientX, clientY }: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>,
        onEnd: () => void,
    ) {
        rayAt(clientX, clientY, dragRay)
        const t = intersectPlane(dragRay, placed)
        if (t === undefined) return false
        const grab = along(dragRay, t)
        const local = toLocal(placed, grab)
        // Faces the camera: its axes are those of the camera, its +Z towards the eye.
        const eye = cameras.eyeOf(camera.pose, [0, 0, 0]) as Vec3Tuple
        const forward = normalize(sub([...camera.pose.target] as Vec3Tuple, eye))
        const right = normalize(cross(forward, [0, 1, 0]))
        const up = cross(right, forward)
        placed.basis = [...right, ...up, -forward[0], -forward[1], -forward[2]]
        // Where the point grabbed went, turning: the plane moves back by as much.
        const turned = add(rotate(placed.basis, local), placed.position)
        placed.position = add(placed.position, sub(grab, turned))
        place(placed)
        const depth = dot(grab, forward)
        const offset = sub(placed.position, grab)
        controls.destroy()
        const move = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            rayAt(event.clientX, event.clientY, dragRay)
            const facing = dot(dragRay.direction, forward)
            if (Math.abs(facing) < 1e-7) return
            const s = (depth - dot(dragRay.origin, forward)) / facing
            if (s < 0) return
            placed.position = add(along(dragRay, s), offset)
            place(placed)
        }
        const end = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            controls = attachControls()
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

    const loop = frames.create(root, (frame) => {
        screen.fit()
        if (activeModel?.poses) {
            const computePass = frame.encoder.beginComputePass()
            activeModel.poses.animate(computePass, activeModel.time)
            computePass.end()
        }
        const pass = scene.begin(frame)
        grid.draw(pass)
        if (activeModel) {
            activeModel.drawn.draw(pass)
            if (outlineActive) {
                activeModel.outlineMask.draw(pass)
                activeModel.outlineHull.draw(pass)
            }
        }
        if (worldPlane?.visible) worldPlane.drawn.draw(pass)
        pass.end()
    })

    return {
        canvas,
        context: surface.context,
        device: root.device,
        root,
        camera,
        scene,
        get worldPlane() {
            return worldPlane
        },
        createWorldUI,
        rayAt,
        initAsync: () => scene.initAsync(),
        // Calls the listener when the camera moves.
        onCameraMove(listener: () => void) {
            cameraListeners.add(listener)
        },
        // Advances orbit camera damping and notifies listeners when the view changed.
        update(delta: number) {
            elapsed += delta
            camera.update(delta)
            if (syncCamera()) cameraMoved()
        },
        // Records and submits the frame, with an outline around the shown model when lit.
        render(shown: Loaded | undefined, lit: boolean) {
            activeModel = shown
            outlineActive = lit
            loop.run(elapsed)
        },
    }
}

const GRID_HALF = 5
const GRID_DIVISIONS = 20
const GRID_STEP = (GRID_HALF * 2) / GRID_DIVISIONS
const GRID_CENTER = GRID_DIVISIONS / 2
const GRID_CENTER_COLOR = d.vec4f(...hexRgba('#5a6273'))
const GRID_LINE_COLOR = d.vec4f(...hexRgba('#363c48'))

const GridVertex = d.struct({ position: d.vec4f, color: d.vec4f })
const SolidPixel = d.struct({ color: d.vec4f })

// The floor under the model, a 10 by 10 grid with a line every 0.5, drawn procedurally as a line
// list with muted sRGB tones (#5a6273 center axes, #363c48 other lines).
function createGridDrawing(): passes.Drawing<typeof GridVertex, d.Infer<typeof SolidPixel>> {
    return {
        label: 'grid',
        Vertex: GridVertex,
        at: (vertexIndex: number, instanceIndex: number) => {
            'use gpu'
            const offset = d.f32(instanceIndex) * GRID_STEP - GRID_HALF
            const end = std.select(d.f32(-GRID_HALF), d.f32(GRID_HALF), (vertexIndex & 1) !== 0)
            const xz = std.select(d.vec2f(offset, end), d.vec2f(end, offset), vertexIndex < 2)
            return GridVertex({
                position: cameras.toClip(d.vec3f(xz.x, 0, xz.y)),
                color: std.select(GRID_LINE_COLOR, GRID_CENTER_COLOR, instanceIndex === GRID_CENTER),
            })
        },
        pixelOf: (vertex) => {
            'use gpu'
            return SolidPixel({ color: vertex.color })
        },
        color: passes.shaded,
        primitive: { topology: 'line-list' },
        draw: (pass) => pass.draw(4, GRID_DIVISIONS + 1),
    }
}

// Computes the uniform scale and translation that fit a model into MODEL_SIZE standing centered on
// the floor, returning the transform and the resulting world-space bounding box in bind pose.
function computePlacement(meshes: readonly gltf.ModelData['meshes'][number][]) {
    const min: Vec3Tuple = [Infinity, Infinity, Infinity]
    const max: Vec3Tuple = [-Infinity, -Infinity, -Infinity]
    for (const mesh of meshes) {
        const p = mesh.positions
        for (let i = 0; i < p.length; i += 3) {
            const x = p[i]!
            const y = p[i + 1]!
            const z = p[i + 2]!
            if (x < min[0]) min[0] = x
            if (y < min[1]) min[1] = y
            if (z < min[2]) min[2] = z
            if (x > max[0]) max[0] = x
            if (y > max[1]) max[1] = y
            if (z > max[2]) max[2] = z
        }
    }
    const sizeX = max[0] - min[0]
    const sizeY = max[1] - min[1]
    const sizeZ = max[2] - min[2]
    const scale = MODEL_SIZE / Math.max(sizeX, sizeY, sizeZ)
    const offset: Vec3Tuple = [
        -((min[0] + max[0]) / 2) * scale,
        -min[1] * scale,
        -((min[2] + max[2]) / 2) * scale,
    ]
    const box: Box = {
        min: [min[0] * scale + offset[0], min[1] * scale + offset[1], min[2] * scale + offset[2]],
        max: [max[0] * scale + offset[0], max[1] * scale + offset[1], max[2] * scale + offset[2]],
    }
    return { scale, offset, box }
}

// Smooth normals for a hull mesh: the area-weighted average of the face normals at each position,
// also where flat-shaded or hard-edged meshes duplicate vertices per face (like the fox).
function smoothNormals(positions: Float32Array, indices: Uint32Array) {
    const vertexCount = positions.length / 3
    const points = new Map<string, Vec3Tuple>()
    const keys = new Array<string>(vertexCount)
    for (let v = 0; v < vertexCount; v++) {
        const k = `${positions[v * 3]!.toFixed(5)},${positions[v * 3 + 1]!.toFixed(5)},${positions[v * 3 + 2]!.toFixed(5)}`
        keys[v] = k
        if (!points.has(k)) points.set(k, [0, 0, 0])
    }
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
        // Area-weighted face normal: (b - a) x (c - a).
        const abx = bx - ax
        const aby = by - ay
        const abz = bz - az
        const acx = cx - ax
        const acy = cy - ay
        const acz = cz - az
        const fx = aby * acz - abz * acy
        const fy = abz * acx - abx * acz
        const fz = abx * acy - aby * acx
        for (const v of [v0, v1, v2]) {
            const normal = points.get(keys[v]!)!
            normal[0] += fx
            normal[1] += fy
            normal[2] += fz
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
        const normal = points.get(keys[v]!)!
        normals[v * 3] = normal[0]
        normals[v * 3 + 1] = normal[1]
        normals[v * 3 + 2] = normal[2]
    }
    return normals
}

function add(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function sub(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>) {
    return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
}

function cross(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function normalize(v: Vec3Tuple): Vec3Tuple {
    const length = Math.hypot(v[0], v[1], v[2]) || 1
    return [v[0] / length, v[1] / length, v[2] / length]
}

// The point at t along a ray.
function along({ origin, direction }: cameras.CpuRay<Vec3Tuple>, t: number): Vec3Tuple {
    return [
        origin[0] + direction[0] * t,
        origin[1] + direction[1] * t,
        origin[2] + direction[2] * t,
    ]
}

// A vector turned by a rotation given as the columns of a 3 by 3 matrix.
function rotate(basis: number[], [x, y, z]: Vec3Tuple): Vec3Tuple {
    return [
        basis[0]! * x + basis[3]! * y + basis[6]! * z,
        basis[1]! * x + basis[4]! * y + basis[7]! * z,
        basis[2]! * x + basis[5]! * y + basis[8]! * z,
    ]
}

// A world point or, with no translation, a direction in the space of the UI plane.
function toLocal({ position, basis }: WorldPlane, point: Vec3Tuple, translate = true): Vec3Tuple {
    const v = translate ? sub(point, position) : point
    return [dot(basis.slice(0, 3), v), dot(basis.slice(3, 6), v), dot(basis.slice(6, 9), v)]
}

// Writes the position and rotation of the UI plane to its column-major world matrix.
function place(placed: WorldPlane) {
    const [b0, b1, b2, b3, b4, b5, b6, b7, b8] = placed.basis
    const [x, y, z] = placed.position
    placed.plane.setTransform([b0!, b1!, b2!, 0, b3!, b4!, b5!, 0, b6!, b7!, b8!, 0, x, y, z, 1])
}

// Where a ray hits the UI plane, as its distance along the ray, or undefined when it misses it.
function intersectPlane(ray: cameras.CpuRay<Vec3Tuple>, placed: WorldPlane) {
    const o = toLocal(placed, ray.origin)
    const d = toLocal(placed, ray.direction, false)
    if (Math.abs(d[2]) < 1e-7) return undefined
    const t = -o[2] / d[2]
    if (t < 0) return undefined
    const x = o[0] + d[0] * t
    const y = o[1] + d[1] * t
    if (Math.abs(x) > placed.width / 2 || Math.abs(y) > placed.height / 2) return undefined
    return t
}

// Where a ray from origin along direction (t >= 0) hits an axis-aligned box, as its t, or
// undefined when it misses it.
function intersectBox(ray: cameras.CpuRay, { min, max }: Box) {
    let tmin = 0
    let tmax = Infinity
    for (let axis = 0; axis < 3; axis++) {
        const o = ray.origin[axis]!
        const d = ray.direction[axis]!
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

// The name of the rest pose of a skinned model without animations.
const REST = 'rest'

const OutlineVertex = d.struct({ position: d.vec4f })
const OutlineTransform = d.struct({ offset: d.vec3f, scale: d.f32, pose: d.u32 })
const LIT_COLOR = d.vec4f(...hexRgba(LIT))
const OUTLINE_CLIP_FACTOR = 2 * OUTLINE_WIDTH

// The outline of a lit model, of the color of its label: first a mask pass stamps the model's
// silhouette into the stencil buffer without writing color or depth; then an inverted hull
// (back faces only, extruded along smooth normals by OUTLINE_WIDTH CSS pixels via passes.viewport)
// draws only where the stencil buffer is still 0.
function createOutlineDrawings(
    root: TgpuRoot,
    scene: World['scene'],
    name: string,
    pool: meshPool.MeshPool<{ smoothNormal: d.Vec3f }>,
    added: meshPool.Model,
    modelPoses: poses.Poses | undefined,
    poseId: number,
    offset: Vec3Tuple,
    scale: number,
) {
    const skinned = modelPoses !== undefined
    const transform = root.createUniform(OutlineTransform, { offset, scale, pose: poseId })
    const inject = () => (cfg: Parameters<ReturnType<typeof pool.inject>>[0]) => {
        const withPool = pool.inject()(cfg)
        return modelPoses ? modelPoses.inject()(withPool) : withPool
    }
    const draw = (pass: Parameters<passes.Drawing['draw']>[0]) => {
        for (const mesh of added.meshes) {
            pass.drawIndexed(mesh.indexCount, 1, mesh.firstIndex, mesh.baseVertex)
        }
    }

    const mask = scene.add({
        label: `${name}_outline_mask`,
        Vertex: OutlineVertex,
        indices: pool.indices,
        inject,
        at: (vertexIndex: number) => {
            'use gpu'
            const raw = meshPool.positionAt(vertexIndex)
            const local = skinned ? poses.skinnedPosition(vertexIndex, raw, transform.$.pose) : raw
            const world = std.add(std.mul(local, transform.$.scale), transform.$.offset)
            return OutlineVertex({ position: cameras.toClip(world) })
        },
        pixelOf: () => {
            'use gpu'
            return SolidPixel({ color: d.vec4f() })
        },
        color: passes.shaded,
        writeMask: 0,
        primitive: { cullMode: 'none' },
        depthStencil: {
            depthWriteEnabled: false,
            depthCompare: 'always',
            stencilFront: { compare: 'always', passOp: 'increment-clamp' },
            stencilBack: { compare: 'always', passOp: 'increment-clamp' },
        },
        draw,
    })

    const hull = scene.add({
        label: `${name}_outline_hull`,
        Vertex: OutlineVertex,
        indices: pool.indices,
        inject,
        at: (vertexIndex: number) => {
            'use gpu'
            let vertex = meshPool.vertexAt(vertexIndex)
            vertex.normal = d.vec3f(pool.extra.smoothNormal(vertexIndex))
            if (skinned) {
                vertex = poses.skinned(vertexIndex, vertex, transform.$.pose)
            }
            const world = std.add(std.mul(vertex.position, transform.$.scale), transform.$.offset)
            let clip = cameras.toClip(world)
            const clipNormal = std.mul(
                cameras.current.$.viewProjection,
                d.vec4f(vertex.normal, 0),
            ).xy
            const len = std.length(clipNormal)
            if (len > 1e-6) {
                const view = passes.viewport.$
                const width = std.div(d.vec2f(OUTLINE_CLIP_FACTOR * view.pixelRatio), view.size)
                // Multiplied by w, it is the same CSS pixel width near and far.
                const pushed = std.mul(std.mul(std.div(clipNormal, len), width), clip.w)
                clip = d.vec4f(std.add(clip.xy, pushed), clip.z, clip.w)
            }
            return OutlineVertex({ position: clip })
        },
        pixelOf: () => {
            'use gpu'
            return SolidPixel({ color: LIT_COLOR })
        },
        color: passes.shaded,
        primitive: { cullMode: 'front' },
        depthStencil: {
            depthWriteEnabled: true,
            depthCompare: 'less',
            stencilFront: { compare: 'equal' },
            stencilBack: { compare: 'equal' },
        },
        draw,
    })

    return { mask, hull }
}

// Computes the true clip duration across channels so animated playback always spans the full clip.
function clipDuration(clip: poses.ClipData) {
    let duration = clip.duration
    for (const channel of clip.channels) {
        const last = channel.times[channel.times.length - 1] ?? 0
        if (last > duration) duration = last
    }
    return duration === clip.duration ? clip : { ...clip, duration }
}

// The model shown and what happens to it: it is shown when the UI emits UI_SHOW, then it emits
// WORLD_SHOWN, or WORLD_SHOW_FAILED when it could not be loaded; UI_ANIMATE switches its animation,
// UI_SPEED scales its playback speed, UI_PAUSE stops it and UI_PLAY plays it again; and
// createSelection lights it up and opens its world-space inspector panel.
function createModels(world: World) {
    const { canvas, root, camera, scene, onCameraMove } = world
    // Each model is loaded once, and again only when it failed.
    const load = cached(async (model): Promise<Loaded> => {
        const { url, animation } = MODELS[model]
        const response = await fetch(url)
        if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
        const data = gltf.read(await response.arrayBuffer())
        const { scale, offset, box } = computePlacement(data.meshes)

        const enriched = {
            images: data.images,
            meshes: data.meshes.map((mesh) => ({
                ...mesh,
                extra: { ...mesh.extra, smoothNormal: smoothNormals(mesh.positions, mesh.indices) },
            })),
        }

        const room = meshPool.roomFor([data])
        const pool = meshPool.create(root, { ...room, extra: { smoothNormal: d.vec3f } })
        const added = pool.add(enriched)

        let modelPoses: poses.Poses | undefined
        let poseId = 0
        let pose: poses.Id | undefined
        let drawn: passes.Drawn
        let animations: string[] = []
        let initial: string | undefined

        if (data.skin) {
            // Each clip by its name, or the rest pose when it has none.
            const clips: Record<string, poses.ClipData> = {}
            for (const clip of data.clips) clips[clip.name] = clipDuration(clip)
            animations = Object.keys(clips)
            initial = animations.includes(animation) ? animation : animations[0]
            if (!initial) clips[REST] = poses.rest
            modelPoses = poses.create(root, data.skin, clips, { capacity: 1 })
            pose = modelPoses.add(initial ?? REST, 0)
            poseId = pose
            const set = instances.create(root, pool, {
                kind: SkinnedModel,
                capacity: added.meshes.length,
            })
            set.add(added, { position: offset, scale, pose: poseId })
            set.flush()
            drawn = scene.add(set.renderer({ shade: shadeSrgb }).pipe(modelPoses.inject()))
        } else {
            const set = instances.create(root, pool, { capacity: added.meshes.length })
            set.add(added, { position: offset, scale })
            set.flush()
            drawn = scene.add(set.renderer({ shade: shadeSrgb }))
        }

        const outline = createOutlineDrawings(
            root,
            scene,
            model,
            pool,
            added,
            modelPoses,
            poseId,
            offset,
            scale,
        )

        // Wait for textures and precompile all model, pose and outline pipelines before showing.
        await Promise.all([
            added.ready,
            modelPoses?.initAsync(),
            drawn.initAsync(),
            outline.mask.initAsync(),
            outline.hull.initAsync(),
        ])

        return {
            model,
            drawn,
            outlineMask: outline.mask,
            outlineHull: outline.hull,
            poses: modelPoses,
            pose,
            animations,
            animation: initial,
            time: 0,
            box,
        }
    })

    let shown: Loaded | undefined
    let paused = false
    let speed = 1

    // Shows a model in place of the one shown, loading it the first time. It rejects when the model
    // could not be loaded, so that it can be tried again.
    async function show(model: Model) {
        const next = await load(model)
        shown = next
        console.log(`[typegpu] rendering the ${model}`)
        events.emit('WORLD_SHOWN', {
            model,
            animations: next.animations,
            animation: next.animation,
        })
        moveLabel()
    }

    // Switches the model shown to another of its animations, from its first frame, which the next
    // frame poses, also while paused.
    function animate(animation: string) {
        if (!shown?.poses || !shown.pose || shown.animation === animation) return
        if (!shown.animations.includes(animation)) return
        shown.poses.play(shown.pose, animation, shown.time)
        shown.animation = animation
    }

    // Where the top of the model is on the screen, for the label of the UI over it. It changes
    // only when the camera moves, the canvas resizes, or another model is shown: the box around the
    // model is that of the pose it was loaded with, so its animation does not move it.
    const labelPoint: Vec3Tuple = [0, 0, 0]
    const projected: Vec3Tuple = [0, 0, 0]
    function moveLabel() {
        if (!shown || !canvas.clientWidth || !canvas.clientHeight) return
        labelPoint[1] = shown.box.max[1] + LABEL_GAP
        if (!camera.projectAt(labelPoint, projected) || projected[2] < 0 || projected[2] > 1) {
            return events.emit('WORLD_LABEL_MOVED', { top: undefined })
        }
        events.emit('WORLD_LABEL_MOVED', {
            top: {
                x: projected[0] * canvas.clientWidth,
                y: projected[1] * canvas.clientHeight,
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
    // its triangles: those of a skinned mesh would have to be posed on the CPU one by one, which
    // takes a long while without a JIT, as with Hermes on iOS.
    const ray: cameras.CpuRay<Vec3Tuple> = { origin: [0, 0, 0], direction: [0, 0, 0] }
    const selection = createSelection(canvas, (x, y) => {
        if (!shown || !canvas.clientWidth || !canvas.clientHeight) return false
        camera.rayAt(x / canvas.clientWidth, y / canvas.clientHeight, ray)
        const boxHit = intersectBox(ray, shown.box)
        if (boxHit === undefined) return false
        // Only block the model when the open world-space panel sits in front of it.
        const placed = world.worldPlane
        if (placed?.visible) {
            const planeHit = intersectPlane(ray, placed)
            if (planeHit !== undefined && planeHit < boxHit) return false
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
            if (shown && !paused) shown.time += delta * speed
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
