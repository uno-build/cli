// Draws the 32×32 icons of the TUI: node tui/assets/draw-icons.mjs
// Shapes are signed distance functions sampled 4×4 per pixel; a pixel is solid when most
// of it is covered, so the PNGs come out as crisp pixel art, which is what the terminal can show
// (it draws a pixel or not, see Image.jsx). Same stroke for both, painted with the brand gradient.
import { writeFileSync } from "node:fs"
import { PNG } from "pngjs"

const SIZE = 32
const STROKE = 3
const SAMPLES = 4

// --gradient-brand: 135deg, #21E5FE 0% → #2321FF 45% → #E420FF 100%
const STOPS = [
    [0, [0x21, 0xe5, 0xfe]],
    [0.45, [0x23, 0x21, 0xff]],
    [1, [0xe4, 0x20, 0xff]],
]
function gradient(x, y) {
    const t = Math.min(1, Math.max(0, (x + y) / (2 * (SIZE - 1))))
    for (let i = 1; i < STOPS.length; i++) {
        const [t1, c1] = STOPS[i]
        const [t0, c0] = STOPS[i - 1]
        if (t <= t1) {
            const k = (t - t0) / (t1 - t0)
            return c0.map((c, j) => Math.round(c + (c1[j] - c) * k))
        }
    }
    return STOPS.at(-1)[1]
}

// Signed distances: negative inside.
const circle = (cx, cy, r) => (x, y) => Math.hypot(x - cx, y - cy) - r
const roundRect = (x0, y0, x1, y1, r) => (x, y) => {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
    const dx = Math.abs(x - cx) - ((x1 - x0) / 2 - r)
    const dy = Math.abs(y - cy) - ((y1 - y0) / 2 - r)
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r
}
const union = (...shapes) => (x, y) => Math.min(...shapes.map((s) => s(x, y)))
const subtract = (a, b) => (x, y) => Math.max(a(x, y), -b(x, y))
// The band of width `w` just inside the edge of a shape.
const outline = (shape, w) => (x, y) => {
    const d = shape(x, y)
    return Math.max(d, -d - w)
}

// The same band for shapes made of overlapping pieces, whose distance is only exact outside:
// outline() would also draw the arcs where the pieces overlap. A point is in the band when it is
// inside and some point within `w` of it is outside.
function trueOutline(shape, w) {
    const disc = []
    for (let dy = -w; dy <= w; dy += 0.25)
        for (let dx = -w; dx <= w; dx += 0.25) if (Math.hypot(dx, dy) <= w) disc.push([dx, dy])
    return (x, y) => (shape(x, y) <= 0 && disc.some(([dx, dy]) => shape(x + dx, y + dy) > 0) ? -1 : 1)
}

function draw(shape, file) {
    const png = new PNG({ width: SIZE, height: SIZE })
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            let covered = 0
            for (let sy = 0; sy < SAMPLES; sy++)
                for (let sx = 0; sx < SAMPLES; sx++)
                    if (shape(x + (sx + 0.5) / SAMPLES, y + (sy + 0.5) / SAMPLES) <= 0) covered++
            const i = (y * SIZE + x) * 4
            const [r, g, b] = gradient(x, y)
            png.data[i] = r
            png.data[i + 1] = g
            png.data[i + 2] = b
            png.data[i + 3] = covered * 2 >= SAMPLES * SAMPLES ? 255 : 0
        }
    }
    writeFileSync(new URL(file, import.meta.url), PNG.sync.write(png))
}

// Local: a laptop. The screen as an outline, and the base as a solid bar with the notch of the hinge.
const screen = outline(roundRect(5, 5, 27, 21, 2.5), STROKE)
const base = subtract(roundRect(1, 23, 31, 27, 1.5), roundRect(12.5, 22, 19.5, 24.5, 1))
draw(union(screen, base), "./local.png")

// Cloud: three bumps on a flat bottom, as an outline of the same stroke.
const cloud = union(
    circle(10.5, 18, 6.5),
    circle(18.5, 13, 8.5),
    circle(25, 19.5, 5.5),
    roundRect(4, 18, 28, 26, 4),
)
draw(trueOutline(cloud, STROKE), "./cloud.png")
