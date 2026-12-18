import { useEffect, useRef, useState } from 'react'
import { Box, Text } from 'ink'
import { session, useSession } from '../session.js'
import { palette, theme } from '../theme.js'
import { checkForUpdate, installUpdate } from '../update.js'
import { Button } from './Button.jsx'
import { Spinner } from './DeviceList.jsx'

export const UPDATE_BANNER_ROWS = 3

// Lives above the screens, so opening a project neither repeats the check nor undoes ×.
export function useUpdate() {
    const [update, setUpdate] = useState(null)
    const pending = useRef(false)
    useEffect(() => {
        const controller = new AbortController()
        checkForUpdate(controller.signal).then((found) => {
            if (!controller.signal.aborted) setUpdate(found)
        })
        return () => controller.abort()
    }, [])

    if (!update) return null

    const install = async () => {
        // Session notifications are throttled. Check again at the moment of the press.
        if (pending.current || session.commands.some((command) => command.running)) return
        pending.current = true
        setUpdate({ ...update, status: 'installing' })
        try {
            const installed = await installUpdate(update.latest)
            setUpdate({ ...update, installed, status: installed ? 'installed' : 'manual' })
        } catch {
            setUpdate({ ...update, status: 'failed' })
        } finally {
            pending.current = false
        }
    }

    return {
        ...update,
        installing: update.status === 'installing',
        restarting: update.status === 'installed' && process.connected,
        install,
        dismiss: () => {
            if (!pending.current) setUpdate(null)
        },
    }
}

function messageOf({ current, latest, status, installed, restarting }, width, quitting) {
    switch (status) {
        case 'installing':
            return quitting ? 'Finishing update before closing…' : `Updating Uno CLI to ${latest}…`
        case 'installed':
            return `Uno CLI updated to ${installed}. ${restarting ? 'Restarting…' : 'Reopen uno to finish.'}`
        case 'failed':
            return 'Update failed.'
        case 'manual':
            return `Update manually to ${latest}. This isn't npm's global install.`
    }

    // Two cells of padding, two gaps, and the Update and × buttons.
    const space = width - 17
    const full = `Uno CLI ${latest} is available (current ${current})`
    const compact = `Uno CLI ${current} → ${latest}`
    if (full.length <= space) return full
    return compact.length <= space ? compact : `Uno CLI ${latest}`
}

export function UpdateBanner({ update, width, inert, quitting }) {
    const { status, installed, installing, restarting, install, dismiss } = update
    const running = useSession().some((command) => command.running)
    return (
        <Box
            height={UPDATE_BANNER_ROWS}
            flexShrink={0}
            paddingY={1}
            paddingLeft={2}
            gap={1}
            backgroundColor={theme.highlight}
            overflow="hidden"
        >
            {installing && <Spinner color={palette.black} />}
            <Box flexGrow={1} flexBasis={0} overflow="hidden">
                <Text color={palette.black} wrap="truncate-end">
                    {messageOf(update, width, quitting)}
                </Text>
            </Box>
            {!installing && !restarting && (
                <>
                    {!installed && status !== 'manual' && (
                        <Button
                            label={status === 'failed' ? 'Retry' : 'Update'}
                            variant="inverse"
                            disabled={running}
                            inert={inert}
                            onPress={install}
                        />
                    )}
                    <Button label="×" variant="dismiss" inert={inert} onPress={dismiss} />
                </>
            )}
        </Box>
    )
}
