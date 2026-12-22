import { colorDepthOf, defaultTheme, type Color, type StyleInput, type Theme } from 'tui'
import { theme, palette } from './lib/theme.js'

// Windows consoles can support RGB without advertising it through TERM or COLORTERM.
export function terminalColors(env: NodeJS.ProcessEnv, windowsDepth?: number) {
    const colors = colorDepthOf(env)
    if (colors === 'none' || colors === 'truecolor') return colors
    if (windowsDepth === 24) return 'truecolor'
    if (windowsDepth === 8) return '256'
    return colors
}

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
