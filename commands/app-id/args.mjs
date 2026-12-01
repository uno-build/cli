// The questions of uno app-id: the app id to set, the team of Apple that registers it and the folder
// of the project. commands/app-id.js reads them as flags, and the TUI asks the app id where something
// needs it, in the dialogs of Run, Build and Credentials.
import { APP_ID_PATTERN, PROVISIONAL_PREFIX } from '../../lib/app-id.js'
import { defineArgs } from '../../lib/args.js'

export const ARGS = defineArgs({
    set: {
        badge: 'app id',
        description: 'The app id to set, like com.example.mygame',
        placeholder: 'com.example.mygame',
        default: '',
        validate: (value) => {
            if (!value) return true
            if (!APP_ID_PATTERN.test(value))
                return `Invalid app id: ${value} (lowercase letters and digits in two or more parts, each starting with a letter, like com.example.mygame)`
            if (value.startsWith(PROVISIONAL_PREFIX))
                return `${PROVISIONAL_PREFIX} is for the provisional app ids of uno create: pick one of your own`
            return true
        },
    },
    team: {
        badge: 'team',
        description: 'The team of Apple to register it in, by its id, with the key that uno keeps of it; by default the team of the only key',
        default: '',
        ask: false,
    },
    dir: {
        description: 'The folder of the project',
        default: '.',
        ask: false,
    },
})
