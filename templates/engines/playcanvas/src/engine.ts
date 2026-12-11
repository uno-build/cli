import { Canvas } from 'uno'
import UIPlayCanvas from 'uno/ui/UIPlayCanvas'
import {
    AnimComponentSystem,
    AppBase,
    AppOptions,
    Asset,
    BoundingBox,
    CameraComponentSystem,
    Color,
    ContainerHandler,
    CULLFACE_FRONT,
    Entity,
    FUNC_ALWAYS,
    FUNC_NOTEQUAL,
    InputFrame,
    KeyboardMouseSource,
    LAYERID_IMMEDIATE,
    LightComponentSystem,
    Mat4,
    Mesh,
    MeshInstance,
    MultiTouchSource,
    OrbitController,
    Pose,
    PRIMITIVE_LINES,
    Quat,
    Ray,
    RenderComponentSystem,
    SEMANTIC_BLENDINDICES,
    SEMANTIC_BLENDWEIGHT,
    SEMANTIC_COLOR,
    SEMANTIC_NORMAL,
    SEMANTIC_POSITION,
    ShaderMaterial,
    STENCILOP_KEEP,
    STENCILOP_REPLACE,
    StencilParameters,
    TextureHandler,
    Vec2,
    Vec3,
    WebgpuGraphicsDevice,
    type AnimTrack,
    type ContainerResource,
    type RenderComponent,
} from 'playcanvas'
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

// A model in the scene: its name, its root entity, the names of its animations and of the one
// playing, and the world-space box around it.
type Loaded = {
    model: Model
    entity: Entity
    animations: string[]
    animation: string | undefined
    box: BoundingBox
}

// The UI plane in the scene, with its size.
type WorldPlane = { plane: Entity; width: number; height: number }

let world: World | undefined
let models: Models | undefined

// Initializes the WebGPU graphics device, PlayCanvas app, scene, camera, controls, model loader
// and pointer selection, returning the canvas, context, device and world-space UI factory that
// the UI draws with too.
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
    world!.render(models!.shown!.entity)
}

// Advances the model animation, pointer selection and camera damping.
export function update(delta: number) {
    models!.update()
    world!.update(delta)
}

// Renders the scene, with an outline around the shown model while it is lit.
export function render() {
    world!.render(models!.lit ? models!.shown?.entity : undefined)
}

// Where the models stand and how they are drawn: the canvas and PlayCanvas WebGPU device, with the
// context and the device that the UI draws with too; the scene with its lights and a grid floor;
// and the camera, which fits the canvas, also when it resizes.
async function createWorld() {
    const canvas = Canvas.init()
    // Instantiating WebgpuGraphicsDevice directly skips WebGL2/Null devices from the bundle.
    // With a stencil buffer, for the outline.
    const graphicsDevice = new WebgpuGraphicsDevice(canvas, { antialias: true, stencil: true })
    await graphicsDevice.initWebGpu(undefined, undefined)
    const { wgpu: device, gpuContext: context } = graphicsDevice as unknown as {
        wgpu: GPUDevice
        gpuContext: GPUCanvasContext
    }

    const options = new AppOptions()
    options.graphicsDevice = graphicsDevice
    options.componentSystems = [
        RenderComponentSystem,
        CameraComponentSystem,
        LightComponentSystem,
        AnimComponentSystem,
    ]
    options.resourceHandlers = [TextureHandler, ContainerHandler]

    const app = new AppBase(canvas)
    app.init(options)

    // Matches the diffuse fill of the three.js hemisphere light (white sky, #444444 ground,
    // intensity 2): PlayCanvas decodes ambientLight from sRGB to linear and adds it directly to
    // dDiffuseLight without dividing by PI.
    app.scene.ambientLight = new Color(0.6, 0.6, 0.6)
    const sun = new Entity('sun', app)
    sun.addComponent('light', { type: 'directional', intensity: 2 })
    sun.setPosition(2, 4, 3)
    // A directional light shines down its -Y axis.
    sun.lookAt(0, 0, 0)
    sun.rotateLocal(90, 0, 0)
    app.root.addChild(sun)

    app.root.addChild(createGrid(app, graphicsDevice))

    const BASE_FOV = 45
    const MIN_ASPECT = 0.7
    const BASE_HALF_TAN = Math.tan(((BASE_FOV / 2) * Math.PI) / 180)

    const camera = new Entity('camera', app)
    camera.addComponent('camera', {
        clearColor: new Color().fromString('#252533'),
        fov: BASE_FOV,
        nearClip: 0.1,
        farClip: 100,
    })
    // Hero 3/4 view: frames the character on the left and its world-space inspector on the right.
    camera.setPosition(-2.85, 1.3, 3.94)
    app.root.addChild(camera)

    // Dragging turns the camera around a point toward the side panel, so that the character sits
    // closer to the left and both frame cleanly, pinching or the wheel zooms, and with damping it
    // slows down after letting go.
    const controls = createControls(camera, canvas, new Vec3(0.86, 0.68, -0.06))

    // What listens to the camera, told when it moves, while dragged or slowing down after, and when
    // the canvas resizes.
    const cameraListeners = new Set<() => void>()
    const cameraMoved = () => cameraListeners.forEach((listener) => listener())
    // Where the camera was when the listeners last heard of it.
    const seen = new Mat4()

    // The device works in pixels. The camera takes its aspect ratio from the device.
    function resize() {
        graphicsDevice.setResolution(
            Math.round(canvas.clientWidth * devicePixelRatio),
            Math.round(canvas.clientHeight * devicePixelRatio),
        )
        const aspect = canvas.clientWidth / (canvas.clientHeight || 1)
        // Keep horizontal framing constant on tall portrait screens (e.g. 19.5:9 / 20:9 phones) so
        // the character and side panel never clip off the left/right edges.
        camera.camera!.fov =
            aspect < MIN_ASPECT
                ? (2 * Math.atan(BASE_HALF_TAN * (MIN_ASPECT / aspect)) * 180) / Math.PI
                : BASE_FOV
        cameraMoved()
    }
    resize()
    window.addEventListener('resize', resize)

    const outline = createOutline(canvas, app, graphicsDevice)
    let worldPlane: WorldPlane | undefined

    // Mounts a world-space UI plane beside the model, angled toward the hero 3/4 camera.
    async function createWorldUI({
        resources,
        textureWidth,
        textureHeight,
        worldWidth,
        worldHeight,
    }: WorldUIOptions): Promise<WorldUI> {
        const { ui, plane, material } = await UIPlayCanvas.create({
            app,
            resources,
            texture_width: textureWidth,
            texture_height: textureHeight,
            world_width: worldWidth,
            world_height: worldHeight,
        })
        // Unlit, with the colors of its texture as they are: no lights, and a white ambient light
        // in place of that of the scene.
        material.useLighting = false
        material.ambient = new Color(1, 1, 1)
        material.shaderChunks.wgsl.set('ambientPS', UNLIT_AMBIENT_WGSL)
        material.update()
        const home = {
            position: new Vec3(1.8, worldHeight / 2, 0.09),
            rotation: new Quat().setFromEulerAngles(0, (-0.95 * 180) / Math.PI, 0),
        }
        plane.setPosition(home.position)
        plane.setRotation(home.rotation)
        // In the immediate layer, after the outline hulls, and transparent so after them.
        plane.render!.layers = [LAYERID_IMMEDIATE]
        plane.enabled = false
        app.root.addChild(plane)
        const placed = { plane, width: worldWidth, height: worldHeight }
        worldPlane = placed
        return {
            ui,
            setVisible(visible: boolean) {
                plane.enabled = visible
                // Opened again, it is back where it started, wherever it was dragged.
                if (visible) {
                    plane.setPosition(home.position)
                    plane.setRotation(home.rotation)
                }
                // Detach the camera while hidden so raycasts skip the invisible panel.
                ui.setCamera((visible ? camera : null) as unknown as Entity)
            },
            startDrag: (pointer, end) => dragPlane(placed, pointer, end),
        }
    }

    // The ray under these CSS pixels of the canvas, from the camera.
    const rayTarget = new Vec3()
    function rayAt(x: number, y: number, ray: Ray) {
        camera.camera!.camera.screenToWorld(
            x,
            y,
            1,
            canvas.clientWidth,
            canvas.clientHeight,
            rayTarget,
        )
        ray.origin.copy(camera.getPosition())
        ray.direction.sub2(rayTarget, ray.origin).normalize()
        return ray
    }

    // Moves the plane like a window: grabbed, it turns to face the camera, parallel to it, with the
    // point grabbed still under the pointer, and follows the pointer on that plane; the controls stop
    // turning the camera until the pointer goes up.
    const dragRay = new Ray()
    const dragOffset = new Vec3()
    function dragPlane(
        placed: WorldPlane,
        { pointerId, clientX, clientY }: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>,
        onEnd: () => void,
    ) {
        const { plane } = placed
        const rect = canvas.getBoundingClientRect()
        rayAt(clientX - rect.left, clientY - rect.top, dragRay)
        const t = intersectPlane(dragRay, placed)
        if (t === undefined) return false
        const grab = dragRay.origin.clone().add(dragRay.direction.clone().mulScalar(t))
        const local = new Mat4().copy(plane.getWorldTransform()).invert().transformPoint(grab)
        plane.setRotation(camera.getRotation())
        // Where the point grabbed went, turning: the plane moves back by as much.
        const turned = plane.getWorldTransform().transformPoint(local)
        plane.setPosition(plane.getPosition().clone().add(grab).sub(turned))
        // The plane it moves on faces the camera, through the point grabbed.
        const normal = camera.forward.clone()
        const depth = normal.dot(grab)
        dragOffset.sub2(plane.getPosition(), grab)
        controls.enabled = false
        const move = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            const rect = canvas.getBoundingClientRect()
            rayAt(event.clientX - rect.left, event.clientY - rect.top, dragRay)
            const facing = dragRay.direction.dot(normal)
            if (Math.abs(facing) < 1e-7) return
            const s = (depth - dragRay.origin.dot(normal)) / facing
            if (s < 0) return
            const point = dragRay.origin.clone().add(dragRay.direction.clone().mulScalar(s))
            plane.setPosition(point.add(dragOffset))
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
        app,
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
        // Advances animations and camera damping, and notifies listeners when the camera moved.
        update(delta: number) {
            app.update(delta)
            controls.update(delta)
            const worldTransform = camera.getWorldTransform()
            if (worldTransform.equals(seen)) return
            seen.copy(worldTransform)
            cameraMoved()
        },
        // Renders the frame, with an outline around this entity, if any.
        render(entity: Entity | undefined) {
            outline.around(entity)
            app.render()
        },
    }
}

// The ambient light of the world-space UI plane: white, whatever that of the scene.
const UNLIT_AMBIENT_WGSL = `
fn addAmbient(worldNormal: vec3f) {
    dDiffuseLight += vec3f(1.0);
}
`

const GRID_VERTEX_WGSL = `
attribute vertex_position: vec3f;
attribute vertex_color: vec4f;
uniform matrix_model: mat4x4f;
uniform matrix_viewProjection: mat4x4f;
varying vColor: vec4f;

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    output.position = uniform.matrix_viewProjection * uniform.matrix_model * vec4f(input.vertex_position, 1.0);
    output.vColor = input.vertex_color;
    return output;
}
`

const GRID_FRAGMENT_WGSL = `
varying vColor: vec4f;

@fragment
fn fragmentMain(input: FragmentInput) -> FragmentOutput {
    var output: FragmentOutput;
    output.color = input.vColor;
    return output;
}
`

// The floor under the model, a grid of 10 by 10 with a line every 0.5, drawn with an unlit WGSL
// shader so the muted sRGB colors (#5a6273 and #363c48) write directly to the framebuffer without
// extra gamma encoding.
function createGrid(app: AppBase, graphicsDevice: WebgpuGraphicsDevice) {
    const half = 5
    const divisions = 20
    const step = (half * 2) / divisions
    const center = new Color().fromString('#5a6273')
    const line = new Color().fromString('#363c48')
    const lineCount = (divisions + 1) * 2
    const positions = new Float32Array(lineCount * 2 * 3)
    const colors = new Float32Array(lineCount * 2 * 4)
    let vertex = 0
    const segment = (x0: number, z0: number, x1: number, z1: number, c: Color) => {
        const p = vertex * 3
        positions[p] = x0
        positions[p + 2] = z0
        positions[p + 3] = x1
        positions[p + 5] = z1
        const ci = vertex * 4
        colors[ci] = colors[ci + 4] = c.r
        colors[ci + 1] = colors[ci + 5] = c.g
        colors[ci + 2] = colors[ci + 6] = c.b
        colors[ci + 3] = colors[ci + 7] = 1
        vertex += 2
    }
    for (let i = 0; i <= divisions; i++) {
        const k = -half + i * step
        const color = i === divisions / 2 ? center : line
        segment(-half, k, half, k, color)
        segment(k, -half, k, half, color)
    }

    const mesh = new Mesh(graphicsDevice)
    mesh.setPositions(positions)
    mesh.setColors(colors)
    mesh.update(PRIMITIVE_LINES)

    const material = new ShaderMaterial({
        uniqueName: 'grid',
        attributes: {
            vertex_position: SEMANTIC_POSITION,
            vertex_color: SEMANTIC_COLOR,
        },
        vertexWGSL: GRID_VERTEX_WGSL,
        fragmentWGSL: GRID_FRAGMENT_WGSL,
    })

    const grid = new Entity('grid', app)
    grid.addComponent('render', {
        meshInstances: [new MeshInstance(mesh, material)],
        castShadows: false,
        receiveShadows: false,
    })
    return grid
}

// Orbit, zoom and pan controls using PlayCanvas's OrbitController with KeyboardMouseSource and
// MultiTouchSource: left drag or one finger orbits, right/middle drag or two fingers pan, and the
// wheel or pinching zooms, with built-in damping.
function createControls(camera: Entity, canvas: HTMLCanvasElement, target: Vec3) {
    if (canvas.style) canvas.style.touchAction = 'none'

    const mouse = new KeyboardMouseSource()
    mouse.attach(canvas)
    const touch = new MultiTouchSource()
    touch.attach(canvas)

    const orbit = new OrbitController()
    orbit.pitchRange = new Vec2(-89, 89)
    orbit.zoomRange = new Vec2(0.5, Infinity)
    const initial = new Pose().look(camera.getPosition(), target)
    orbit.attach(initial, false)
    camera.setPosition(initial.position)
    camera.setEulerAngles(initial.angles)

    const frame = new InputFrame({ move: [0, 0, 0], rotate: [0, 0] })
    const buttons = [0, 0, 0]
    let touchCount = 0
    let distance = initial.distance

    return {
        // Whether the input turns, pans and zooms the camera: while disabled it is read and dropped.
        enabled: true,
        update(delta: number) {
            const mouseInput = mouse.read()
            const touchInput = touch.read()
            for (let i = 0; i < 3; i++) buttons[i] = Math.max(0, buttons[i]! + mouseInput.button[i]!)
            touchCount = Math.max(0, touchCount + touchInput.count[0]!)
            if (!this.enabled) {
                mouseInput.mouse.fill(0)
                mouseInput.wheel.fill(0)
                touchInput.touch.fill(0)
                touchInput.pinch.fill(0)
            }

            const panScale = distance / (canvas.clientHeight || 1)
            const move: [number, number, number] = [0, 0, mouseInput.wheel[0]! * 0.001]
            const rotate: [number, number] = [0, 0]

            if (buttons[0]! > 0) {
                rotate[0] += mouseInput.mouse[0]! * 0.2
                rotate[1] += mouseInput.mouse[1]! * 0.2
            } else if (buttons[1]! > 0 || buttons[2]! > 0) {
                move[0] -= mouseInput.mouse[0]! * panScale
                move[1] += mouseInput.mouse[1]! * panScale
            } else if (touchCount === 1) {
                rotate[0] += touchInput.touch[0]! * 0.2
                rotate[1] += touchInput.touch[1]! * 0.2
            } else if (touchCount === 2) {
                move[0] -= touchInput.touch[0]! * panScale
                move[1] += touchInput.touch[1]! * panScale
                move[2] += touchInput.pinch[0]! * 0.003
            }

            frame.deltas.move.append(move)
            frame.deltas.rotate.append(rotate)
            const pose = orbit.update(frame, delta)
            distance = pose.distance
            camera.setPosition(pose.position)
            camera.setEulerAngles(pose.angles)
        },
    }
}

// Scales a model to MODEL_SIZE at most and stands it on the floor, at the middle. Mesh bounds are
// in bind pose, so they do not depend on skin matrices. Returns the world-space box around it.
function place(entity: Entity) {
    entity.syncHierarchy()
    const boxes = (entity.findComponents('render') as RenderComponent[]).flatMap((render) =>
        render.meshInstances.flatMap((meshInstance) => {
            if (!meshInstance.mesh) return []
            const box = new BoundingBox()
            box.setFromTransformedAabb(
                meshInstance.mesh.aabb,
                meshInstance.node.getWorldTransform(),
            )
            return [box]
        }),
    )
    const box = boxes[0]!.clone()
    for (let i = 1; i < boxes.length; i++) box.add(boxes[i]!)
    const size = box.halfExtents.clone().mulScalar(2)
    const scale = MODEL_SIZE / Math.max(size.x, size.y, size.z)
    const min = box.getMin()
    entity.setLocalScale(scale, scale, scale)
    entity.setPosition(-box.center.x * scale, -min.y * scale, -box.center.z * scale)
    return new BoundingBox(
        new Vec3(0, box.halfExtents.y * scale, 0),
        new Vec3(
            box.halfExtents.x * scale,
            box.halfExtents.y * scale,
            box.halfExtents.z * scale,
        ),
    )
}

// Where a ray hits the UI plane, as its distance from the origin of the ray, or undefined when it
// misses it.
function intersectPlane(ray: Ray, { plane, width, height }: WorldPlane) {
    const inverse = new Mat4().copy(plane.getWorldTransform()).invert()
    const origin = inverse.transformPoint(ray.origin)
    const direction = inverse.transformVector(ray.direction)
    if (Math.abs(direction.z) < 1e-7) return undefined
    const t = -origin.z / direction.z
    if (t < 0) return undefined
    const x = origin.x + direction.x * t
    const y = origin.y + direction.y * t
    if (Math.abs(x) > width / 2 || Math.abs(y) > height / 2) return undefined
    // The plane is not scaled, so the distance along the ray is the same in its local space.
    return t
}

// The model shown and what happens to it: it is shown when the UI emits UI_SHOW, then it emits
// WORLD_SHOWN, or WORLD_SHOW_FAILED when it could not be loaded; UI_ANIMATE switches its animation,
// UI_SPEED scales its playback speed, UI_PAUSE stops it and UI_PLAY plays it again; and
// createSelection lights it up and opens its world-space inspector panel.
function createModels(world: World) {
    const { canvas, app, onCameraMove, rayAt } = world
    const { camera } = world
    // The engine downloads with XMLHttpRequest, so the GLB arrives through fetch as the asset
    // contents.
    async function loadGlb(url: string) {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
        const asset = new Asset(url, 'container', { url, contents: await response.arrayBuffer() })
        app.assets.add(asset)
        try {
            await new Promise<void>((resolve, reject) => {
                asset.ready(() => resolve())
                asset.once('error', (error: string) => reject(new Error(error)))
                app.assets.load(asset)
            })
        } catch (error) {
            app.assets.remove(asset)
            throw error
        }
        return asset.resource as ContainerResource
    }

    // Each model is loaded once, and again only when it failed.
    const load = cached(async (model): Promise<Loaded> => {
        const { url, animation } = MODELS[model]
        const resource = await loadGlb(url)
        const entity = resource.instantiateRenderEntity()
        const box = place(entity)
        app.root.addChild(entity)
        const tracks = resource.animations.map((asset) => asset.resource as AnimTrack)
        const initial = tracks.find((track) => track.name === animation) ?? tracks[0]
        if (initial) {
            const anim = entity.addComponent('anim', { activate: true })!
            // The first state assigned is the one that plays.
            anim.assignAnimation(initial.name, initial)
            for (const track of tracks) {
                if (track !== initial) anim.assignAnimation(track.name, track)
            }
        }
        entity.enabled = false
        const animations = tracks.map((track) => track.name)
        return { model, entity, animations, animation: initial?.name, box }
    })

    let shown: Loaded | undefined
    let paused = false
    let speed = 1

    // Shows a model in place of the one shown, loading it the first time. It rejects when the model
    // could not be loaded, so that it can be tried again.
    async function show(model: Model) {
        const next = await load(model)
        if (shown) shown.entity.enabled = false
        next.entity.enabled = true
        if (next.entity.anim) {
            next.entity.anim.playing = !paused
            next.entity.anim.speed = speed
        }
        shown = next
        console.log(`[playcanvas] rendering the ${model}`)
        events.emit('WORLD_SHOWN', {
            model,
            animations: next.animations,
            animation: next.animation,
        })
        moveLabel()
    }

    // Switches the model shown to another of its animations, from its first frame, which shows at
    // once, also while paused.
    function animate(animation: string) {
        const anim = shown?.entity.anim
        if (!shown || !anim?.baseLayer || shown.animation === animation) return
        if (!shown.animations.includes(animation)) return
        anim.baseLayer.transition(animation, 0, 0)
        if (paused) {
            anim.playing = true
            anim.baseLayer.update(0)
            anim.playing = false
        }
        shown.animation = animation
    }

    // Where the top of the model is on the screen, for the label of the UI over it. It changes
    // only when the camera moves, the canvas resizes, or another model is shown: the box around the
    // model is that of the pose it was loaded with, so its animation does not move it.
    const viewMat = new Mat4()
    const viewProjMat = new Mat4()
    function moveLabel() {
        if (!shown || !canvas.clientWidth || !canvas.clientHeight) return
        const cameraComponent = camera.camera!
        // Compute directly from the entity's current transform: PlayCanvas only refreshes the
        // camera's cached view matrix on prerender, after update() and after start() shows the fox.
        viewMat.copy(camera.getWorldTransform()).invert()
        viewProjMat.mul2(cameraComponent.projectionMatrix, viewMat)
        const m = viewProjMat.data
        const y = shown.box.getMax().y + LABEL_GAP
        const cx = y * m[4] + m[12]
        const cy = y * m[5] + m[13]
        const cz = y * m[6] + m[14]
        const cw = y * m[7] + m[15]
        // Behind the camera, or past its near/far clip planes.
        if (cw <= 0 || cz / cw < -1 || cz / cw > 1) {
            return events.emit('WORLD_LABEL_MOVED', { top: undefined })
        }
        events.emit('WORLD_LABEL_MOVED', {
            top: {
                x: ((cx / cw + 1) / 2) * canvas.clientWidth,
                y: ((1 - cy / cw) / 2) * canvas.clientHeight,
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
        if (shown?.entity.anim) shown.entity.anim.speed = speed
    })
    events.on('UI_PAUSE', () => {
        paused = true
        if (shown?.entity.anim) shown.entity.anim.playing = false
    })
    events.on('UI_PLAY', () => {
        paused = false
        if (shown?.entity.anim) shown.entity.anim.playing = true
    })

    // Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on
    // its triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long
    // while without a JIT, as with Hermes on iOS.
    const ray = new Ray()
    const boxPoint = new Vec3()
    const selection = createSelection(canvas, (x, y) => {
        if (!shown || !canvas.clientWidth || !canvas.clientHeight) return false
        rayAt(x, y, ray)
        if (!shown.box.intersectsRay(ray, boxPoint)) return false
        // Only block the model when the open world-space panel sits in front of it.
        const placed = world.worldPlane
        if (placed?.plane.enabled) {
            const planeHit = intersectPlane(ray, placed)
            if (planeHit !== undefined && planeHit < boxPoint.distance(ray.origin)) return false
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

const OUTLINE_VERTEX_WGSL = `
#include "transformCoreVS"
attribute vertex_normal: vec3f;
uniform matrix_view: mat4x4f;
uniform matrix_projection: mat4x4f;
uniform uOutlineWidth: vec2f;

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    let modelMatrix = getModelMatrix();
    let worldPos = modelMatrix * vec4f(vertex_position.xyz, 1.0);
    var clip = uniform.matrix_viewProjection * worldPos;
    let modelMatrix3 = mat3x3f(modelMatrix[0].xyz, modelMatrix[1].xyz, modelMatrix[2].xyz);
    let normalScale = 1.0 / max(
        vec3f(
            dot(modelMatrix3[0], modelMatrix3[0]),
            dot(modelMatrix3[1], modelMatrix3[1]),
            dot(modelMatrix3[2], modelMatrix3[2]),
        ),
        vec3f(1e-12),
    );
    let worldNormal = modelMatrix3 * (vertex_normal * normalScale);
    let viewNormal = (uniform.matrix_view * vec4f(worldNormal, 0.0)).xyz;
    let clipNormal = (uniform.matrix_projection * vec4f(viewNormal, 0.0)).xy;
    let len = length(clipNormal);
    if (len > 1e-6) {
        // Multiplied by w, it is the same width near and far.
        clip = vec4f(clip.xy + (clipNormal / len) * uniform.uOutlineWidth * clip.w, clip.z, clip.w);
    }
    output.position = clip;
    return output;
}
`

const OUTLINE_FRAGMENT_WGSL = `
uniform uOutlineColor: vec4f;

@fragment
fn fragmentMain(input: FragmentInput) -> FragmentOutput {
    var output: FragmentOutput;
    output.color = uniform.uOutlineColor;
    return output;
}
`

// The outline of a lit model, of the color of its label: an inverted hull, a copy of each of its
// meshes that shows only its back faces, pushed out along the normals by the same pixels all
// around, so that it peeks out behind the edges of the model. The model marks its pixels in the
// stencil buffer, which the device needs, and the hull is drawn after it in the immediate layer,
// only on the pixels that are not marked: around the model, and not where one of its parts is in
// front of another. It is one more draw of the model, with no pass over the whole screen.
function createOutline(
    canvas: HTMLCanvasElement,
    app: AppBase,
    graphicsDevice: WebgpuGraphicsDevice,
) {
    const litColor = new Color().fromString(LIT)
    const hullStencil = new StencilParameters({
        func: FUNC_NOTEQUAL,
        ref: 1,
        fail: STENCILOP_KEEP,
        zfail: STENCILOP_KEEP,
        zpass: STENCILOP_KEEP,
    })
    const markStencil = new StencilParameters({
        func: FUNC_ALWAYS,
        ref: 1,
        zpass: STENCILOP_REPLACE,
    })

    const material = new ShaderMaterial({
        uniqueName: 'outline',
        attributes: {
            vertex_position: SEMANTIC_POSITION,
            vertex_normal: SEMANTIC_NORMAL,
        },
        vertexWGSL: OUTLINE_VERTEX_WGSL,
        fragmentWGSL: OUTLINE_FRAGMENT_WGSL,
    })
    // Show only back faces, drawn only where the model did not mark the stencil buffer.
    material.cull = CULLFACE_FRONT
    material.stencilFront = hullStencil
    material.stencilBack = hullStencil
    material.setParameter('uOutlineColor', [litColor.r, litColor.g, litColor.b, 1])

    // Its width in clip space, which follows the size of the canvas.
    const width = new Float32Array(2)
    function resize() {
        width[0] = (2 * OUTLINE_WIDTH) / (canvas.clientWidth || 1)
        width[1] = (2 * OUTLINE_WIDTH) / (canvas.clientHeight || 1)
        material.setParameter('uOutlineWidth', width)
    }
    resize()
    window.addEventListener('resize', resize)

    // The hull mesh instances of each model entity, made the first time it is outlined.
    const hulls = new WeakMap<Entity, MeshInstance[]>()
    const none: MeshInstance[] = []
    let outlined = none

    function hullsOf(entity: Entity) {
        let hull = hulls.get(entity)
        if (!hull) {
            hull = createHulls(entity, app, graphicsDevice, material, markStencil)
            hulls.set(entity, hull)
        }
        return hull
    }

    return {
        // Outlines this entity, and no other, or none.
        around(entity: Entity | undefined) {
            const next = entity ? hullsOf(entity) : none
            if (next === outlined) return
            for (const hull of outlined) hull.visible = false
            for (const hull of next) hull.visible = true
            outlined = next
        },
    }
}

// A hull for each mesh instance of this entity, sharing its node and skin instance so that it
// follows its transform and animation. Rendered in LAYERID_IMMEDIATE after LAYERID_WORLD, where
// the model's meshes mark their pixels in the stencil buffer.
function createHulls(
    entity: Entity,
    app: AppBase,
    graphicsDevice: WebgpuGraphicsDevice,
    material: ShaderMaterial,
    markStencil: StencilParameters,
) {
    const hullInstances: MeshInstance[] = []
    for (const render of entity.findComponents('render') as RenderComponent[]) {
        for (const meshInstance of render.meshInstances) {
            if (!meshInstance.mesh) continue
            meshInstance.stencilFront = markStencil
            meshInstance.stencilBack = markStencil

            const hullMesh = createHullMesh(graphicsDevice, meshInstance.mesh)
            const hull = new MeshInstance(hullMesh, material, meshInstance.node)
            if (meshInstance.skinInstance) hull.skinInstance = meshInstance.skinInstance
            // Its bounds would be posed on the CPU, which takes a long while without a JIT, as with
            // Hermes on iOS: it is as big as its mesh, so it is drawn when its mesh is.
            hull.cull = false
            hull.visible = false
            hullInstances.push(hull)
        }
    }

    const holder = new Entity('outline', app)
    holder.addComponent('render', {
        meshInstances: hullInstances,
        layers: [LAYERID_IMMEDIATE],
        castShadows: false,
        receiveShadows: false,
    })
    app.root.addChild(holder)
    return hullInstances
}

// A copy of a mesh with smooth normals: the average of those of the faces around each point, also
// where the mesh has a vertex for each face, as on a sharp edge or a flat-shaded model like the
// fox. Pushed out along the normals of each face, the hull would split open at its edges.
function createHullMesh(graphicsDevice: WebgpuGraphicsDevice, mesh: Mesh) {
    const vertexBuffer = mesh.vertexBuffer
    const vertexCount = vertexBuffer.numVertices
    const positions = new Float32Array(vertexCount * 3)
    mesh.getPositions(positions)

    const primitive = mesh.primitive[0]!
    const indexed = Boolean(primitive.indexed && mesh.indexBuffer[0])
    const allIndices: number[] = []
    if (indexed) mesh.getIndices(allIndices)
    const base = primitive.base ?? 0
    const baseVertex = primitive.baseVertex ?? 0
    const count = indexed ? primitive.count : vertexCount
    const vertex = (i: number) => (indexed ? allIndices[base + i]! + baseVertex : base + i)

    // The vertices at the same point have one normal.
    const points = new Map<string, Vec3>()
    const key = (v: number) =>
        `${positions[v * 3]!.toFixed(5)},${positions[v * 3 + 1]!.toFixed(5)},${positions[v * 3 + 2]!.toFixed(5)}`
    const a = new Vec3()
    const b = new Vec3()
    const c = new Vec3()
    const cb = new Vec3()
    const ab = new Vec3()
    const face = new Vec3()
    for (let i = 0; i + 2 < count; i += 3) {
        const v0 = vertex(i)
        const v1 = vertex(i + 1)
        const v2 = vertex(i + 2)
        a.set(positions[v0 * 3]!, positions[v0 * 3 + 1]!, positions[v0 * 3 + 2]!)
        b.set(positions[v1 * 3]!, positions[v1 * 3 + 1]!, positions[v1 * 3 + 2]!)
        c.set(positions[v2 * 3]!, positions[v2 * 3 + 1]!, positions[v2 * 3 + 2]!)
        // As big as the face, so that a big face weighs more than a small one.
        cb.sub2(c, b)
        ab.sub2(a, b)
        face.cross(cb, ab)
        for (const v of [v0, v1, v2]) {
            const k = key(v)
            const normal = points.get(k)
            if (normal) normal.add(face)
            else points.set(k, face.clone())
        }
    }
    for (const normal of points.values()) {
        if (normal.lengthSq() > 0) normal.normalize()
    }
    const normals = new Float32Array(vertexCount * 3)
    for (let v = 0; v < vertexCount; v++) {
        const normal = points.get(key(v))
        if (!normal) continue
        normals[v * 3] = normal.x
        normals[v * 3 + 1] = normal.y
        normals[v * 3 + 2] = normal.z
    }

    const hull = new Mesh(graphicsDevice)
    hull.setPositions(positions)
    hull.setNormals(normals)

    const format = vertexBuffer.getFormat()
    for (const semantic of [SEMANTIC_BLENDWEIGHT, SEMANTIC_BLENDINDICES] as const) {
        const element = format.elements.find((e) => e.name === semantic)
        if (!element) continue
        const data = new Float32Array(vertexCount * element.numComponents)
        mesh.getVertexStream(semantic, data)
        hull.setVertexStream(
            semantic,
            data,
            element.numComponents,
            vertexCount,
            element.dataType,
            element.normalize,
            element.asInt,
        )
    }

    if (indexed) {
        const indices =
            base > 0 || baseVertex > 0 || count !== allIndices.length
                ? allIndices.slice(base, base + count).map((i) => i + baseVertex)
                : allIndices
        hull.setIndices(indices)
    }
    hull.update()
    return hull
}
