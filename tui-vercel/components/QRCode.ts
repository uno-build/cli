import QR from 'qrcode'
import { center, text, type Frame, type Rect } from 'tui'
import { palette } from '../../tui/theme.js'
import { style } from '../theme.ts'

// Keep the four-module quiet zone intact. Never show a clipped code.
export function createQRCode(value: string) {
    const { modules } = QR.create(value, { errorCorrectionLevel: 'M' })
    const size = modules.size + 8
    const dark = (x: number, y: number) =>
        x >= 4 && y >= 4 && x < size - 4 && y < size - 4 && modules.get(y - 4, x - 4) === 1
    return (frame: Frame, area: Rect) => {
        const full = area.columns >= size * 2 && area.rows >= size
        if (area.columns < size || area.rows < Math.ceil(size / 2)) return false
        const rect = center(area, full ? size * 2 : size, full ? size : Math.ceil(size / 2))
        const ink = style(palette.ink[950], palette.ink[0])
        for (let y = 0; y < rect.rows; y++) {
            let line = ''
            for (let x = 0; x < size; x++) {
                if (full) line += dark(x, y) ? '██' : '  '
                else
                    line += dark(x, y * 2)
                        ? dark(x, y * 2 + 1)
                            ? '█'
                            : '▀'
                        : dark(x, y * 2 + 1)
                          ? '▄'
                          : ' '
            }
            text(frame, rect.x, rect.y + y, line, ink)
        }
        return true
    }
}
