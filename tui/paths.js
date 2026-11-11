import { homedir } from "node:os"

const HOME = homedir()

// A path as the shell writes it, with ~ for the home folder: ~/projects/game.
export function tildePath(path) {
    return path === HOME || path.startsWith(HOME + "/") ? "~" + path.slice(HOME.length) : path
}
