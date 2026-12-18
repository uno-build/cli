// The colours of the uno design system (uno-design-system/guidelines, uno.build/styles.css),
// with the semantic tokens of its dark theme, which is the one that suits a terminal.
// Names follow the CSS custom properties: --text-primary is theme.text.primary, and so on.

export const palette = {
    brand: {
        50: "#F0F0FF", 100: "#E4E4FF", 200: "#CDCDFE", 300: "#B0B0FE", 400: "#9898FD", 500: "#8080FD",
        600: "#6A5AF0", 700: "#5340D9", 800: "#4230AB", 900: "#372A85", 950: "#221A55",
    },
    ink: {
        0: "#FFFFFF", 50: "#F4F4F8", 100: "#E4E4EC", 200: "#C4C4D4", 300: "#9494AC", 400: "#6E6E8A",
        500: "#4E4E68", 600: "#35354A", 700: "#252533", 800: "#1A1A26", 900: "#12121C", 950: "#0B0B12",
    },
    // The spectrum of the logo and of --gradient-brand (cyan 0% → electric 45% → magenta 100%).
    // The guidelines allow the gradient once per view: the hero or the primary action, never both.
    cyan: "#21E5FE",
    electric: "#2321FF",
    magenta: "#E420FF",
    mist: "#E3E4FD",
    // Not of the design system: the highlight, the warnings, and the URLs, a blue apart from the cyan
    // and from the brand of the links.
    black: "#000000",
    orange: "#FBC366",
    yellow: "#FFEA3D",
    blue: "#5AB8FF",
}

export const theme = {
    bg: {
        page: palette.ink[900],
        subtle: palette.ink[800],
        raised: palette.ink[800],
        inset: palette.ink[950],
        overlay: "#22222F",
    },
    text: {
        primary: palette.ink[50], // the value itself
        secondary: "#A8A8BE", // supporting text
        tertiary: "#7C7C94", // timestamps, units, hints
        disabled: "#55556B", // empty states
        inverse: palette.ink[900],
    },
    border: {
        subtle: "#1F1F2C",
        default: "#2A2A3A",
        strong: "#3A3A4E",
    },
    // What stands out without being a status: the folders of the projects, and what goes on,
    // like Stopping… or Building….
    highlight: palette.orange,
    // In dark mode the brand inverts: #8080FD fill with a dark label (5.6:1). Never white on #8080FD.
    brand: {
        text: palette.brand[400],
        solid: palette.brand[500],
        solidHover: palette.brand[400],
        solidActive: palette.brand[300],
        onSolid: palette.ink[950],
        ring: palette.brand[400],
    },
    status: {
        success: "#5BE0A6",
        // --success-bg, rgba(27, 196, 125, 0.15), over --bg-overlay: a terminal has no alpha.
        successBg: "#213A3B",
        warning: palette.yellow,
        danger: "#FF8A9E",
        // --danger-bg, rgba(255, 77, 106, 0.15), over --bg-page, and stronger for the hover (0.25) and
        // the press (0.4, the alpha of --danger-border): a terminal has no alpha.
        dangerBg: "#361B28",
        dangerBgHover: "#4D2130",
        dangerBgActive: "#712A3B",
        info: "#6BD5F5",
    },
}

// The margin around the whole TUI, in cells, on every side.
export const SCREEN_MARGIN = 1
