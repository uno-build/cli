// What the provisional app ids start with, which no real one does.
export const PROVISIONAL_PREFIX = 'uno.build.'

export function isProvisional(id) {
    return typeof id === 'string' && id.startsWith(PROVISIONAL_PREFIX)
}
