// "My Game!" → "my-game"
export function slug(text) {
    return text
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
}

// A size in bytes as people read it: 420 B, 12.4 KB, 1.8 MB.
export function formatBytes(size) {
    if (size < 1024) return `${size} B`
    const units = ['KB', 'MB', 'GB']
    let value = size / 1024
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit += 1
    }
    return `${value.toFixed(1)} ${units[unit]}`
}
