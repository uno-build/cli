// When a project was opened, as the start screen says it, which keeps the projects in
// ~/.uno/projects.json (see lib/projects.js): just now, 5 min ago, 3 h ago, yesterday,
// 4 days ago. Nothing for a time it cannot read.
export function ago(time, now = Date.now()) {
    const minutes = Math.floor((now - Date.parse(time)) / 60_000)
    if (!Number.isFinite(minutes)) return ""
    if (minutes < 1) return "just now"
    if (minutes < 60) return `${minutes} min ago`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours} h ago`
    const days = Math.floor(hours / 24)
    return days === 1 ? "yesterday" : `${days} days ago`
}
