import { Canvas } from 'uno'
import UIBabylon from 'uno/ui/UIBabylon'
import type { AssetContainer } from '@babylonjs/core/assetContainer.js'
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js'
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js'
import { Constants } from '@babylonjs/core/Engines/constants.js'
import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine.js'
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js'
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js'
import type { Material } from '@babylonjs/core/Materials/material.js'
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js'
import { Matrix, Quaternion, Vector2, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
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
    type WorldUI,
    type WorldUIOptions,
} from './shared'

type World = Awaited<ReturnType<typeof createWorld>>
type Models = ReturnType<typeof createModels>
type Box = { min: Vector3; max: Vector3 }

// A model in the scene: its name, its asset container, the name of the animation playing and the
// box around it.
type Loaded = {
    model: Model
    container: AssetContainer
    animation: string | undefined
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

// Shows the first model and precompiles the outline shaders, which would otherwise pause the first
// select for a moment.
export async function start() {
    await models!.show('fox')
    await world!.precompile(models!.shown!.container)
}

// Advances pointer selection.
export function update(_delta: number) {
    models!.update()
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
    // Babylon's WebDeviceInputSystem probes "onwheel" in document.createElement("div") and calls
    // canvas.focus(), which the native uno runtime does not implement.
    canvas.focus ??= () => {}
    try {
        document.createElement('div')
    } catch {
        const createElement = document.createElement.bind(document)
        document.createElement = ((tag: string) =>
            tag === 'div'
                ? ({ onwheel: null } as unknown as HTMLElement)
                : createElement(tag)) as typeof document.createElement
    }
    // With a stencil buffer, for the outline.
    const engine = new WebGPUEngine(canvas, {
        antialias: true,
        adaptToDeviceRatio: true,
        stencil: true,
    })
    await engine.initAsync()
    const device = engine._device

    const scene = new Scene(engine)
    // glTF and the three.js version of this example are right-handed.
    scene.useRightHandedSystem = true
    scene.clearColor = Color4.FromHexString('#252533FF')
    // Pointer selection uses AABB ray-box intersection in createModels(); skipping scene mesh
    // picking avoids posing skinned triangles on the CPU on every pointer event.
    scene.skipPointerMovePicking = true
    scene.skipPointerDownPicking = true
    scene.skipPointerUpPicking = true
    // Rendering group 1 draws the outline hulls after the model, keeping the depth and stencil
    // buffers that group 0 wrote.
    scene.setRenderingAutoClearDepthStencil(1, false, false, false)

    const hemisphere = new HemisphericLight('hemisphere', new Vector3(0, 1, 0), scene)
    hemisphere.groundColor = Color3.FromHexString('#444444')
    hemisphere.intensity = 2
    const sun = new DirectionalLight('sun', new Vector3(-2, -4, -3), scene)
    sun.intensity = 2
    createGrid(scene)

    const BASE_FOV = Math.PI / 4
    const MIN_ASPECT = 0.7
    const BASE_HALF_TAN = Math.tan(BASE_FOV / 2)

    // Hero 3/4 view: frames the character on the left and its world-space inspector on the right,
    // turning around a point toward the side panel so that both frame cleanly.
    const camera = new ArcRotateCamera('camera', 0, 0, 1, new Vector3(0.86, 0.68, -0.06), scene)
    camera.setPosition(new Vector3(-2.85, 1.3, 3.94))
    camera.fov = BASE_FOV
    camera.minZ = 0.1
    camera.maxZ = 100
    camera.lowerRadiusLimit = 0.5
    camera.wheelDeltaPercentage = 0.01
    camera.pinchDeltaPercentage = 0.01
    camera.attachControl(canvas, true)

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
        const aspect = canvas.clientWidth / (canvas.clientHeight || 1)
        // Keep horizontal framing constant on tall portrait screens (e.g. 19.5:9 / 20:9 phones) so
        // the character and side panel never clip off the left/right edges.
        camera.fov =
            aspect < MIN_ASPECT ? 2 * Math.atan(BASE_HALF_TAN * (MIN_ASPECT / aspect)) : BASE_FOV
        camera.getProjectionMatrix(true)
        cameraMoved()
    }
    resize()
    window.addEventListener('resize', resize)

    const outline = createOutline(canvas, scene)
    let worldPlane: WorldPlane | undefined

    // Mounts a world-space UI plane beside the model, angled toward the hero 3/4 camera.
    async function createWorldUI({
        resources,
        textureWidth,
        textureHeight,
        worldWidth,
        worldHeight,
    }: WorldUIOptions): Promise<WorldUI> {
        const { ui, plane, material } = await UIBabylon.create({
            scene,
            resources,
            texture_width: textureWidth,
            texture_height: textureHeight,
            world_width: worldWidth,
            world_height: worldHeight,
        })
        // Unlit, with the colors of its texture as they are, and seen from both sides.
        material.disableLighting = true
        material.emissiveColor = Color3.White()
        material.backFaceCulling = false
        plane.isPickable = false
        const home = {
            position: new Vector3(1.8, worldHeight / 2, 0.09),
            rotation: Quaternion.RotationYawPitchRoll(-0.95, 0, 0),
        }
        plane.position.copyFrom(home.position)
        plane.rotationQuaternion = home.rotation.clone()
        // Drawn after the outline hulls, in their rendering group, and transparent so after them.
        plane.renderingGroupId = 1
        plane.isVisible = false
        const placed = { plane, width: worldWidth, height: worldHeight }
        worldPlane = placed
        return {
            ui,
            setVisible(visible: boolean) {
                plane.isVisible = visible
                // Opened again, it is back where it started, wherever it was dragged.
                if (visible) {
                    plane.position.copyFrom(home.position)
                    plane.rotationQuaternion!.copyFrom(home.rotation)
                }
                // Detach the camera while hidden so picking skips the invisible panel.
                ui.setCamera((visible ? camera : null) as unknown as ArcRotateCamera)
            },
            startDrag: (pointer, end) => dragPlane(placed, pointer, end),
        }
    }

    // The ray under these client pixels, from the near plane, with its direction to the far plane:
    // a point on it is origin + t * direction, from t = 0 at the near plane to 1 at the far one.
    const viewProjection = new Matrix()
    const inverse = new Matrix()
    function rayAt(clientX: number, clientY: number, origin: Vector3, direction: Vector3) {
        const rect = canvas.getBoundingClientRect()
        const x = ((clientX - rect.left) / rect.width) * 2 - 1
        const y = 1 - ((clientY - rect.top) / rect.height) * 2
        camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), viewProjection)
        viewProjection.invertToRef(inverse)
        Vector3.TransformCoordinatesFromFloatsToRef(x, y, 0, inverse, origin)
        Vector3.TransformCoordinatesFromFloatsToRef(x, y, 1, inverse, direction)
        direction.subtractInPlace(origin)
    }

    // Moves the plane like a window: grabbed, it turns to face the camera, parallel to it, with the
    // point grabbed still under the pointer, and follows the pointer on that plane; the camera stops
    // turning until the pointer goes up.
    const dragOrigin = new Vector3()
    const dragDirection = new Vector3()
    const dragNormal = new Vector3()
    const dragOffset = new Vector3()
    const dragPoint = new Vector3()
    function dragPlane(
        placed: WorldPlane,
        { pointerId, clientX, clientY }: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>,
        onEnd: () => void,
    ) {
        const { plane } = placed
        rayAt(clientX, clientY, dragOrigin, dragDirection)
        const t = intersectPlane(dragOrigin, dragDirection, placed)
        if (t === undefined) return false
        const grab = dragOrigin.add(dragDirection.scale(t))
        const local = Vector3.TransformCoordinates(
            grab,
            Matrix.Invert(plane.computeWorldMatrix(true)),
        )
        Matrix.Invert(camera.getViewMatrix()).decompose(undefined, plane.rotationQuaternion!)
        // Where the point grabbed went, turning: the plane moves back by as much.
        const turned = Vector3.TransformCoordinates(local, plane.computeWorldMatrix(true))
        plane.position.addInPlace(grab).subtractInPlace(turned)
        camera.getDirectionToRef(Vector3.Forward(true), dragNormal)
        plane.position.subtractToRef(grab, dragOffset)
        const along = Vector3.Dot(grab, dragNormal)
        camera.detachControl()
        const move = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            rayAt(event.clientX, event.clientY, dragOrigin, dragDirection)
            const facing = Vector3.Dot(dragDirection, dragNormal)
            if (Math.abs(facing) < 1e-7) return
            const s = (along - Vector3.Dot(dragOrigin, dragNormal)) / facing
            if (s < 0) return
            dragOrigin.addToRef(dragDirection.scaleToRef(s, dragPoint), dragPoint)
            dragPoint.addToRef(dragOffset, plane.position)
        }
        const end = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return
            camera.attachControl(canvas, true)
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

    // Renders the frame, with an outline around this container, if any, ends the frame so that
    // the UI draws over the submitted scene, and notifies listeners if the camera moved.
    function render(container: AssetContainer | undefined) {
        outline.around(container)
        engine.beginFrame()
        scene.render(false)
        engine.endFrame()
        const view = camera.getViewMatrix()
        if (view.equals(seen)) return
        seen.copyFrom(view)
        cameraMoved()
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

// The UI plane in the scene, with its size.
type WorldPlane = { plane: Mesh; width: number; height: number }

// Where a ray from origin along dir hits the UI plane, as the t of origin + t * dir, from 0 to 1, or
// undefined when it misses it.
function intersectPlane(origin: Vector3, dir: Vector3, { plane, width, height }: WorldPlane) {
    const inverse = Matrix.Invert(plane.computeWorldMatrix(true))
    const o = Vector3.TransformCoordinates(origin, inverse)
    const d = Vector3.TransformNormal(dir, inverse)
    if (Math.abs(d.z) < 1e-7) return undefined
    const t = -o.z / d.z
    if (t < 0 || t > 1) return undefined
    if (Math.abs(o.x + d.x * t) > width / 2 || Math.abs(o.y + d.y * t) > height / 2)
        return undefined
    return t
}

// Where a ray from origin along dir hits an axis-aligned box, as the t of origin + t * dir, from 0
// to 1, or undefined when it misses it.
function intersectBox(origin: Vector3, dir: Vector3, { min, max }: Box) {
    let tmin = 0
    let tmax = 1
    for (const axis of ['x', 'y', 'z'] as const) {
        const d = dir[axis]
        const o = origin[axis]
        if (Math.abs(d) < 1e-7) {
            if (o < min[axis] || o > max[axis]) return undefined
        } else {
            let t1 = (min[axis] - o) / d
            let t2 = (max[axis] - o) / d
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
    const { canvas, engine, scene, camera, onCameraMove, rayAt } = world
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
        const groups = container.animationGroups
        const initial = groups.find((group) => group.name === animation) ?? groups[0]
        return { model, container, animation: initial?.name, box }
    })

    let shown: Loaded | undefined
    let paused = false
    let speed = 1

    // The animations play with the time of the scene, which stops while paused.
    function retime() {
        scene.animationTimeScale = paused ? 0 : speed
    }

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
        events.emit('WORLD_SHOWN', {
            model,
            animations: next.container.animationGroups.map((group) => group.name),
            animation: next.animation,
        })
        moveLabel()
    }

    // Switches the model shown to another of its animations.
    function animate(animation: string) {
        if (!shown || shown.animation === animation) return
        const group = shown.container.animationGroups.find((group) => group.name === animation)
        if (!group) return
        shown.container.animationGroups.forEach((other) => other !== group && other.stop())
        // From its first frame, which shows at once, also while paused.
        group.start(true)
        group.goToFrame(group.from)
        shown.animation = group.name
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
    events.on('UI_ANIMATE', ({ animation }) => animate(animation))
    events.on('UI_SPEED', ({ speed: next }) => ((speed = next), retime()))
    events.on('UI_PAUSE', () => ((paused = true), retime()))
    events.on('UI_PLAY', () => ((paused = false), retime()))

    // Whether the pointer at these CSS pixels of the canvas is on the box around the model. Not on
    // its triangles: those of a skinned mesh are posed on the CPU one by one, which takes a long
    // while without a JIT, as with Hermes on iOS.
    const origin = new Vector3()
    const dir = new Vector3()
    const selection = createSelection(canvas, (x, y) => {
        if (!shown || !canvas.clientWidth || !canvas.clientHeight) return false
        const rect = canvas.getBoundingClientRect()
        rayAt(rect.left + x, rect.top + y, origin, dir)
        const boxHit = intersectBox(origin, dir, shown.box)
        if (boxHit === undefined) return false
        // Only block the model when the open world-space panel sits in front of it.
        const placed = world.worldPlane
        if (placed?.plane.isVisible) {
            const planeHit = intersectPlane(origin, dir, placed)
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
