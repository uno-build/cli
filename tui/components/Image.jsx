import { readFileSync } from "node:fs"
import { useMemo } from "react"
import { Box, Text } from "ink"
import { PNG } from "pngjs"

// Draws a PNG with half blocks, which every terminal shows: each cell holds two pixels, one on top
// of the other, the top one as the colour of ▀ and the bottom one as the background. So an image of
// 32×32 pixels takes 32 columns and 16 rows. Meant for icons and small bitmaps.
//
// src: a path, a file URL or a Buffer with the PNG.
// width / height: the size in pixels to draw it at. With only one of them, the other keeps the
// aspect ratio; with neither, the size of the PNG. Larger PNGs are reduced averaging the pixels,
// so they keep their colours instead of flickering.
// Pixels with an alpha under `alphaThreshold` are transparent: they show whatever is behind.
// With `background`, translucent pixels are blended over that colour instead of cut.
//
// Ink reduces the colours to 256 or 16 in terminals without true colour.
export function Image({ src, width, height, alphaThreshold = 128, background }) {
    const rows = useMemo(() => {
        const image = resize(decode(src), width, height)
        return toCells(image, { alphaThreshold, background: background && parseHex(background) })
    }, [src, width, height, alphaThreshold, background])

    return (
        <Box flexDirection="column" flexShrink={0}>
            {rows.map((runs, i) => (
                <Text key={i} wrap="truncate">
                    {runs.map((run, j) => (
                        <Text key={j} color={run.fg} backgroundColor={run.bg}>
                            {run.text}
                        </Text>
                    ))}
                </Text>
            ))}
        </Box>
    )
}

function decode(src) {
    const { width, height, data } = PNG.sync.read(Buffer.isBuffer(src) ? src : readFileSync(src))
    return { width, height, data }
}

// Resizes with a box filter: each new pixel is the average of the pixels it covers, weighted by
// their alpha so that transparent pixels do not darken the edges. Growing repeats pixels.
function resize(image, width, height) {
    if (!width && !height) return image
    width ??= Math.max(1, Math.round((height * image.width) / image.height))
    height ??= Math.max(1, Math.round((width * image.height) / image.width))
    if (width === image.width && height === image.height) return image

    const data = Buffer.alloc(width * height * 4)
    for (let y = 0; y < height; y++) {
        const y0 = Math.floor((y * image.height) / height)
        const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / height))
        for (let x = 0; x < width; x++) {
            const x0 = Math.floor((x * image.width) / width)
            const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / width))

            let r = 0, g = 0, b = 0, a = 0
            for (let sy = y0; sy < y1; sy++) {
                for (let sx = x0; sx < x1; sx++) {
                    const i = (sy * image.width + sx) * 4
                    const alpha = image.data[i + 3]
                    r += image.data[i] * alpha
                    g += image.data[i + 1] * alpha
                    b += image.data[i + 2] * alpha
                    a += alpha
                }
            }
            const o = (y * width + x) * 4
            const count = (x1 - x0) * (y1 - y0)
            if (a) {
                data[o] = Math.round(r / a)
                data[o + 1] = Math.round(g / a)
                data[o + 2] = Math.round(b / a)
            }
            data[o + 3] = Math.round(a / count)
        }
    }
    return { width, height, data }
}

// Turns the pixels into rows of runs of text, joining cells with the same colours into one run.
function toCells({ width, height, data }, { alphaThreshold, background }) {
    const pixel = (x, y) => {
        if (y >= height) return null
        const i = (y * width + x) * 4
        const a = data[i + 3]
        if (background) {
            const t = a / 255
            const mix = (c, k) => Math.round(c * t + background[k] * (1 - t))
            return hex(mix(data[i], 0), mix(data[i + 1], 1), mix(data[i + 2], 2))
        }
        return a < alphaThreshold ? null : hex(data[i], data[i + 1], data[i + 2])
    }

    const rows = []
    for (let y = 0; y < height; y += 2) {
        const runs = []
        for (let x = 0; x < width; x++) {
            const top = pixel(x, y)
            const bottom = pixel(x, y + 1)
            const cell =
                top && bottom ? (top === bottom ? { text: "█", fg: top } : { text: "▀", fg: top, bg: bottom })
                : top ? { text: "▀", fg: top }
                : bottom ? { text: "▄", fg: bottom }
                : { text: " " }

            const last = runs.at(-1)
            if (last && last.fg === cell.fg && last.bg === cell.bg) last.text += cell.text
            else runs.push(cell)
        }
        rows.push(runs)
    }
    return rows
}

const hex = (r, g, b) => "#" + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)
const parseHex = (color) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
