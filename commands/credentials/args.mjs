// The questions of uno credentials: the platform, the type of credential and what to do with it, and what that needs.
// commands/credentials.js reads them as flags, and the TUI asks them in a dialog, so both ask the same.
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineArgs } from '../../lib/args.js'

const doing =
    (...actions) =>
    (args) =>
        actions.includes(args.action)

export const ARGS = defineArgs({
    platform: {
        badge: 'platform',
        description: 'Which platform?',
        options: [{ value: 'android', label: 'Android' }],
    },
    type: {
        badge: 'type',
        description: 'Which credential?',
        options: [
            {
                value: 'keystore',
                label: 'Keystore',
                hint: '(the upload key that signs the release builds)',
            },
        ],
    },
    action: {
        badge: 'do',
        description: 'What should we do?',
        options: [
            { value: 'list', label: 'List', hint: '(the keys uno keeps)' },
            { value: 'create', label: 'Create', hint: '(a new upload key)' },
            { value: 'import', label: 'Import', hint: '(a keystore you already have)' },
            { value: 'remove', label: 'Remove', hint: '(deletes the key for good)' },
        ],
    },
    // The keystore to import, whose password is UNO_KEYSTORE_PASSWORD or the .password file next to it.
    file: {
        badge: 'file',
        description: 'Which keystore?',
        placeholder: 'keys/release.jks, or drop it here',
        path: true,
        required: true,
        validate: (file) =>
            (existsSync(resolve(file)) && statSync(resolve(file)).isFile()) ||
            `Keystore not found: ${file}`,
        when: doing('import'),
    },
    // Never asked: the only key of the keystore, unless it has several.
    alias: {
        description: 'The key of the keystore, when it has several',
        default: '',
        ask: false,
        when: doing('import'),
    },
    // The project, by the id of its uno.config.json. Removing takes it always given, never from the folder, so that
    // the key of another project is not removed by mistake.
    id: {
        badge: 'project',
        description: 'The id of the project',
        default: '',
        ask: doing('remove'),
        validate: (value, args) =>
            args.action === 'remove' && !value
                ? '--id is required to remove a keystore: it is never taken from the folder.'
                : true,
    },
    all: {
        description: 'The keys of every project, not only of this one',
        type: 'boolean',
        default: false,
        ask: false,
        when: doing('list'),
    },
    config: {
        description: 'The uno.config.json of the project',
        default: 'uno.config.json',
        ask: false,
    },
})
