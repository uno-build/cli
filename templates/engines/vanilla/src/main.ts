import { Canvas } from 'uno'
import * as UI from './ui'

const canvas = Canvas.init()

// App
async function main() {
    const adapter = await navigator.gpu.requestAdapter()
    const device = await adapter!.requestDevice()
    const context = canvas.getContext('webgpu')
    const format = navigator.gpu.getPreferredCanvasFormat()

    context.configure({
        device,
        format,
        alphaMode: 'premultiplied',
    })

    // The cube turns on its own while unpaused, and dragging turns it by hand with inertia.
    let paused = false
    let rotY = 0
    let rotX = 0
    let velY = 0
    let velX = 0
    let dragging: number | undefined
    let lastX = 0
    let lastY = 0
    let lastTime: number | undefined

    canvas.addEventListener('pointerdown', (event: PointerEvent) => {
        dragging = event.pointerId
        lastX = event.offsetX
        lastY = event.offsetY
        velY = velX = 0
    })
    canvas.addEventListener('pointermove', (event: PointerEvent) => {
        if (event.pointerId !== dragging) return
        const dY = (event.offsetX - lastX) * 0.008
        const dX = (event.offsetY - lastY) * 0.008
        lastX = event.offsetX
        lastY = event.offsetY
        rotY += dY
        rotX += dX
        velY = dY
        velX = dX
    })
    const release = (event: PointerEvent) => {
        if (event.pointerId === dragging) dragging = undefined
    }
    canvas.addEventListener('pointerup', release)
    canvas.addEventListener('pointercancel', release)
    canvas.addEventListener('pointerleave', release)

    await UI.init({ canvas, context, device, togglePause: () => (paused = !paused) })

    const module = device.createShaderModule({ code: cubeWGSL })

    const pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module },
        fragment: {
            module,
            targets: [
                {
                    format,
                },
            ],
        },
        primitive: {
            topology: 'triangle-list',
            cullMode: 'back',
        },
        depthStencil: {
            format: 'depth24plus',
            depthWriteEnabled: true,
            depthCompare: 'less',
        },
    })

    // Uniforms: rotY, rotX, aspect (padded to 16 bytes)
    const uniformBuffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    })

    let depthTexture: GPUTexture | undefined
    function getDepthView() {
        if (
            !depthTexture ||
            depthTexture.width !== canvas.width ||
            depthTexture.height !== canvas.height
        ) {
            depthTexture?.destroy()
            depthTexture = device.createTexture({
                size: [canvas.width, canvas.height],
                format: 'depth24plus',
                usage: GPUTextureUsage.RENDER_ATTACHMENT,
            })
        }
        return depthTexture.createView()
    }

    function frame(time: number) {
        const delta = lastTime !== undefined ? (time - lastTime) / 1000 : 0
        lastTime = time
        if (dragging === undefined) {
            rotY += velY
            rotX += velX
            if (!paused) {
                rotY += delta
                rotX += delta * 0.7
            }
        }
        const damp = Math.exp(-8 * delta)
        velY *= damp
        velX *= damp
        device.queue.writeBuffer(
            uniformBuffer,
            0,
            new Float32Array([rotY, rotX, canvas.width / canvas.height, 0]),
        )

        const commandEncoder = device.createCommandEncoder()
        const textureView = context.getCurrentTexture().createView()

        const renderPassDescriptor: GPURenderPassDescriptor = {
            colorAttachments: [
                {
                    view: textureView,
                    clearValue: [0, 0, 0, 1],
                    loadOp: 'clear',
                    storeOp: 'store',
                },
            ],
            depthStencilAttachment: {
                view: getDepthView(),
                depthClearValue: 1,
                depthLoadOp: 'clear',
                depthStoreOp: 'store',
            },
        }

        const passEncoder = commandEncoder.beginRenderPass(renderPassDescriptor)
        passEncoder.setPipeline(pipeline)
        passEncoder.setBindGroup(0, bindGroup)
        passEncoder.draw(36)
        passEncoder.end()

        device.queue.submit([commandEncoder.finish()])
        UI.update()
        requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
}

function resize() {
    canvas.width = Math.round(canvas.clientWidth * devicePixelRatio)
    canvas.height = Math.round(canvas.clientHeight * devicePixelRatio)
}
resize()
window.addEventListener('resize', resize)

const cubeWGSL = /*wgsl*/ `
struct Uniforms {
  rotY: f32,
  rotX: f32,
  aspect: f32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VSOut {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
}

// 8 corners of the cube
const corners = array<vec3f, 8>(
  vec3(-1, -1, -1), vec3(1, -1, -1), vec3(1, 1, -1), vec3(-1, 1, -1),
  vec3(-1, -1,  1), vec3(1, -1,  1), vec3(1, 1,  1), vec3(-1, 1,  1),
);

// 6 faces * 2 triangles * 3 vertices (counter-clockwise from outside)
const indices = array<u32, 36>(
  4, 5, 6, 4, 6, 7, // front  (+z)
  1, 0, 3, 1, 3, 2, // back   (-z)
  0, 4, 7, 0, 7, 3, // left   (-x)
  5, 1, 2, 5, 2, 6, // right  (+x)
  7, 6, 2, 7, 2, 3, // top    (+y)
  0, 1, 5, 0, 5, 4, // bottom (-y)
);

@vertex
fn vs_main(@builtin(vertex_index) i: u32) -> VSOut {
  let p = corners[indices[i]] * 0.5;

  // Rotate around Y and X
  let ry = vec3(p.x * cos(u.rotY) + p.z * sin(u.rotY), p.y, -p.x * sin(u.rotY) + p.z * cos(u.rotY));
  let r = vec3(ry.x, ry.y * cos(u.rotX) - ry.z * sin(u.rotX), ry.y * sin(u.rotX) + ry.z * cos(u.rotX));

  // Move away from the camera and project (perspective, depth in [0, 1])
  let v = r - vec3(0.0, 0.0, 3.0);
  // In portrait, shrink so the cube fits the width instead of the height
  let f = 1.0 / tan(radians(45.0) * 0.5) * min(u.aspect, 1.0);
  let near = 0.1;
  let far = 100.0;
  let z = v.z * far / (near - far) + near * far / (near - far);

  var out: VSOut;
  out.position = vec4f(v.x * f / u.aspect, v.y * f, z, -v.z);
  out.color = corners[indices[i]] * 0.5 + 0.5;
  return out;
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4f {
  return vec4f(in.color, 1.0);
}
`

main()
