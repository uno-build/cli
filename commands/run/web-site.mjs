import { copyFile, link, stat, symlink } from 'node:fs/promises'

export async function linkSiteEntry(from, to, platform = process.platform) {
    if (platform !== 'win32') return symlink(from, to)
    // Junctions work without Developer Mode, but only for directories.
    if ((await stat(from)).isDirectory()) return symlink(from, to, 'junction')
    try {
        await link(from, to)
    } catch (error) {
        // Hard links require the same volume and a filesystem that supports them.
        if (!['EXDEV', 'ENOTSUP', 'ENOSYS', 'EPERM'].includes(error.code)) throw error
        await copyFile(from, to)
    }
}
