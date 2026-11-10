import { useMemo } from "react"
import { Box, Text } from "ink"
import QR from "qrcode"

const DARK = "#0B0B12" // --uno-ink-950
const LIGHT = "#FFFFFF"

// Size in terminal cells of the QR of `value`, in each mode, so the caller can choose one.
export function qrSize(value, margin = 4) {
    const modules = QR.create(value, { errorCorrectionLevel: "M" }).modules.size + margin * 2
    return {
        full: { columns: modules * 2, rows: modules },
        compact: { columns: modules, rows: Math.ceil(modules / 2) },
    }
}

// Draws a QR code dark on light, with a quiet zone of `margin` modules (the standard asks for 4).
//
// mode "full": each module is two cells side by side painted with their background colour, so it is
// square and nothing depends on the font: no glyph has to fill the cell, and line spacing leaves no
// gaps between rows. The most reliable for a phone, but it takes twice the width and height.
//
// mode "compact": half blocks (▀ ▄ █), two modules per cell, one on top of the other. Half the size,
// but with line spacing above 1, or a font whose blocks do not fill the cell, thin light lines
// appear between rows, and some phones then fail to read it.
export function QRCode({ value, margin = 4, mode = "full" }) {
    const lines = useMemo(() => {
        const { modules } = QR.create(value, { errorCorrectionLevel: "M" })
        const size = modules.size + margin * 2
        const dark = (row, col) => {
            const r = row - margin
            const c = col - margin
            return r >= 0 && c >= 0 && r < modules.size && c < modules.size && modules.get(r, c) === 1
        }

        const lines = []
        if (mode === "full") {
            for (let row = 0; row < size; row++) {
                // Runs of the same colour, each one Text with that background.
                const runs = []
                for (let col = 0; col < size; col++) {
                    const color = dark(row, col) ? DARK : LIGHT
                    if (runs.length && runs.at(-1).color === color) runs.at(-1).text += "  "
                    else runs.push({ color, text: "  " })
                }
                lines.push(runs)
            }
        } else {
            for (let row = 0; row < size; row += 2) {
                let text = ""
                for (let col = 0; col < size; col++) {
                    const top = dark(row, col)
                    const bottom = dark(row + 1, col)
                    text += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " "
                }
                lines.push([{ color: null, text }])
            }
        }
        return lines
    }, [value, margin, mode])

    return (
        <Box flexDirection="column" flexShrink={0}>
            {lines.map((runs, i) => (
                // wrap="truncate" so Ink never trims the spaces of the quiet zone.
                <Text key={i} wrap="truncate">
                    {runs.map((run, j) =>
                        run.color ? (
                            <Text key={j} backgroundColor={run.color}>
                                {run.text}
                            </Text>
                        ) : (
                            <Text key={j} color={DARK} backgroundColor={LIGHT}>
                                {run.text}
                            </Text>
                        ),
                    )}
                </Text>
            ))}
        </Box>
    )
}
