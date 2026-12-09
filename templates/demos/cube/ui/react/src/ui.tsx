import { useState } from 'react'
import { ResourcesUI, UI } from 'uno/ui'
import { registerRootComponent, Text, View } from 'uno/ui/react'
import type { UIOptions } from './shared'

// The UI of the game, drawn with @uno.build/ui and React in front of the cube: a button at the
// bottom that stops it and turns it again.
let ui: UI | undefined

export async function init({ canvas, context, device, togglePause }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    const image = await fetch('assets/ChangaOne.png')
        .then((response) => response.blob())
        .then(createImageBitmap)
    resources.registerFont('ChangaOne', { image, data })
    ;({ ui } = await UI.create({ resources }))
    registerRootComponent(Controls, { ui }).mount({ togglePause })

    function resize() {
        ui!.setViewport(canvas.clientWidth, canvas.clientHeight)
        ui!.setDevicePixelRatio(devicePixelRatio)
    }
    resize()
    window.addEventListener('resize', resize)
}

// Applies the changes to the UI and draws it over what the frame has drawn so far, so main.ts calls
// it last in each frame, once the cube is submitted.
export function update() {
    if (!ui) return
    ui.update()
    ui.draw()
}

function Controls({ togglePause }: { togglePause: () => boolean }) {
    const [paused, setPaused] = useState(false)

    return (
        <View
            style={{
                width: '100%',
                height: '100%',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                alignItems: 'center',
                padding: '32px',
                pointerEvents: 'none',
            }}
        >
            <View
                style={{
                    padding: '12px 24px',
                    backgroundColor: '#E8613C',
                    borderRadius: '12px',
                }}
                onClick={() => setPaused(togglePause())}
            >
                <Text
                    style={{
                        fontFamily: 'ChangaOne',
                        fontSize: '22px',
                        color: '#FFFFFF',
                        // So that the click reaches the button.
                        pointerEvents: 'none',
                    }}
                >
                    {paused ? 'Resume' : 'Pause'}
                </Text>
            </View>
        </View>
    )
}
