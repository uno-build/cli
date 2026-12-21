import { defaultTheme, type Color, type StyleInput, type Theme } from 'tui'
import { theme, palette } from '../tui/theme.js'

// The shared palette is plain JavaScript. Only the renderer needs tui's hex color type.
export function style(fg: string, bg: string = theme.bg.page, bold = false): StyleInput {
    return { fg: fg as Color, bg: bg as Color, bold }
}

export const colors: Theme = {
    ...defaultTheme,
    primary: style(theme.brand.text, theme.bg.raised, true),
    surface: style(theme.text.secondary, theme.bg.raised),
    highlight: style(theme.brand.onSolid, theme.brand.solid, true),
    selected: style(theme.text.primary, palette.brand[950], true),
    muted: style(theme.text.tertiary),
    border: style(theme.brand.ring, theme.bg.overlay),
    heading: style(theme.text.primary, theme.bg.overlay, true),
    disabled: style(theme.text.tertiary, theme.bg.raised),
}
