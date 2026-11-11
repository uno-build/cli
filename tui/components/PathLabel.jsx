import { Text } from "ink"
import { basename } from "node:path"
import { tildePath } from "../paths.js"
import { theme } from "../theme.js"

// The path of a folder in `width` columns, with ~ for the home folder, in grey but for the name
// of the folder, in white: ~/projects/game. One that does not fit loses its start, to an ellipsis,
// and the name stays whole while it can. dim: all of it in the grey of what cannot be used.
export function PathLabel({ path, width, dim = false }) {
    const [folder, name] = fit(tildePath(path), basename(path), width)
    return (
        <Text wrap="truncate">
            <Text color={dim ? theme.text.disabled : theme.text.tertiary}>{folder}</Text>
            <Text color={dim ? theme.text.disabled : theme.text.primary} bold>
                {name}
            </Text>
        </Text>
    )
}

// The path in `width` columns, as its folder and its name.
function fit(path, name, width) {
    if (width < 2) return ["", ""]
    if (path.length <= width) return [path.slice(0, -name.length), name]
    const shown = "…" + path.slice(path.length - (width - 1))
    if (shown.length - name.length >= 1) return [shown.slice(0, -name.length), name]
    return ["…", name.slice(name.length - (width - 1))]
}
