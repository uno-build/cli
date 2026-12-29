// The history of the builds of the project of the folder, the ones uno build made (see lib/builds.js): lists them,
// newest first, as their manifests have them, with their paths absolute and folder, the folder of each, or deletes
// one, its folder and all it has, by its id. Its result is { builds }, or { id, folder } of the one deleted.
//
// Usage: uno builds [--action list|delete] [--id <id>] [--platform ios|android|macos|web|all]
import { defineArgs, fail, parseFlags, resolveArgs, run } from '../lib/args.js'
import { deleteBuild, listBuilds } from '../lib/builds.js'

const ARGS = defineArgs({
    action: {
        badge: 'do',
        description: 'What should we do?',
        options: [
            { value: 'list', label: 'List', hint: '(the builds of the project, the newest first)' },
            { value: 'delete', label: 'Delete', hint: '(a build, with all it made)' },
        ],
        default: 'list',
    },
    id: {
        description: 'Which build? Its id, like 20261203-141205-ios',
        placeholder: '20261203-141205-ios',
        required: true,
        when: (args) => args.action === 'delete',
    },
    platform: {
        description: 'Of which platform?',
        options: [
            { value: 'all', hint: '(iOS, Android, macOS and the web)' },
            { value: 'ios', label: 'iOS' },
            { value: 'android', label: 'Android' },
            { value: 'macos', label: 'macOS' },
            { value: 'web', label: 'Web' },
        ],
        default: 'all',
        when: (args) => args.action === 'list',
    },
})

function main() {
    const args = resolveArgs(
        ARGS,
        parseFlags(ARGS, { description: 'Lists the builds of the project that uno build made, or deletes one.' }),
    )
    if (args.action === 'delete') {
        const folder = deleteBuild(process.cwd(), args.id)
        if (!folder) {
            fail(`There is no build ${args.id}: uno builds lists the ones there are.`, {
                code: 'not_found',
                arg: 'id',
                value: args.id,
            })
        }
        return { id: args.id, folder }
    }
    const builds = listBuilds(process.cwd())
    return { builds: args.platform === 'all' ? builds : builds.filter((build) => build.platform === args.platform) }
}

run(main)
