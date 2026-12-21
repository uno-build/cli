import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { createImage, drawImage, type Frame, type Rect } from 'tui'

const images = new Map<string, ReturnType<typeof createImage>>()
export function image(frame: Frame, area: Rect, src: URL) {
    let bitmap = images.get(src.href)
    if (!bitmap) {
        const { data, width, height } = PNG.sync.read(readFileSync(src))
        bitmap = createImage(data, width, height)
        images.set(src.href, bitmap)
    }
    drawImage(frame, area, bitmap)
}
