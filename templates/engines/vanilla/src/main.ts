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

    // The cube turns with its own time, which the Pause button of the UI stops.
    let paused = false
    let cubeTime = 0
    let lastTime: number | undefined
    await UI.init({ canvas, context, device, actions: { Pause: () => (paused = !paused) } })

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

    // Uniforms: time, aspect (padded to 16 bytes)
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
        if (!paused && lastTime !== undefined) cubeTime += (time - lastTime) / 1000
        lastTime = time
        device.queue.writeBuffer(
            uniformBuffer,
            0,
            new Float32Array([cubeTime, canvas.width / canvas.height, 0, 0]),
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
  time: f32,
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
  let a = u.time;
  let b = u.time * 0.7;
  let ry = vec3(p.x * cos(a) + p.z * sin(a), p.y, -p.x * sin(a) + p.z * cos(a));
  let r = vec3(ry.x, ry.y * cos(b) - ry.z * sin(b), ry.y * sin(b) + ry.z * cos(b));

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
