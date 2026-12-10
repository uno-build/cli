import { createSignal } from 'solid-js'
import { ResourcesUI, UI } from 'uno/ui'
import { registerRootComponent, Text, View } from 'uno/ui/solid'
import { BUTTON_LOOKS, BUTTON_SIZE, type UIOptions } from './shared'

// The UI of the game, drawn with @uno.build/ui and Solid in front of the cube, in two layers:
// - a HUD without Yoga, with the frames per second at the top right;
// - over it, a button at the bottom laid out with Yoga and Solid that stops the cube and turns it
//   again.
let ui: UI | undefined
let hud: Hud | undefined

export async function init({ canvas, context, device, togglePause }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    ;({ ui } = await UI.create({ resources }))
    hud = await createHud(resources)
    registerRootComponent(Controls, { ui }).mount({ togglePause })

    function resize() {
        for (const layer of [hud!.ui, ui!]) {
            layer.setViewport(canvas.clientWidth, canvas.clientHeight)
            layer.setDevicePixelRatio(devicePixelRatio)
        }
    }
    resize()
    window.addEventListener('resize', resize)
}

// Applies the changes to the UI and draws it over what the frame has drawn so far, so main.ts calls
// it last in each frame, once the cube is submitted: the HUD first, and the button over it.
export function update() {
    if (!ui || !hud) return
    hud.update()
    ui.update()
    ui.draw()
}

function Controls(props: { togglePause: () => boolean }) {
    const [paused, setPaused] = createSignal(false)
    // It lights up with the pointer over it, a mouse, or while pressed, also by a finger.
    const [over, setOver] = createSignal(false)
    const [pressed, setPressed] = createSignal(false)
    const look = () => BUTTON_LOOKS[pressed() || over() ? 'lit' : 'rest']

    return (
        <View
            style={{
                width: '100%',
                height: '100%',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                alignItems: 'center',
                padding: '32px',
                // So that drags outside the button reach the cube underneath.
                pointerEvents: 'none',
            }}
        >
            {/* The whole width of the screen, up to 400px on desktop. */}
            <View
                style={{
                    width: '100%',
                    maxWidth: '400px',
                    height: BUTTON_SIZE,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: '12px',
                    backgroundColor: look().background,
                }}
                onPointerOver={() => setOver(true)}
                onPointerOut={() => {
                    setOver(false)
                    setPressed(false)
                }}
                onPointerDown={() => setPressed(true)}
                onPointerUp={() => setPressed(false)}
                onPointerCancel={() => {
                    setOver(false)
                    setPressed(false)
                }}
                onClick={() => setPaused(props.togglePause())}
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
                    {paused() ? 'Resume' : 'Pause'}
                </Text>
            </View>
        </View>
    )
}

type Hud = Awaited<ReturnType<typeof createHud>>

async function createHud(resources: ResourcesUI) {
    const { ui } = await UI.create({ resources, yoga: false })
    // The frames per second, counted over half a second, at the top right.
    const fps = ui.create()!
    fps.style('fontFamily', 'ChangaOne')
    fps.style('fontSize', '16px')
    fps.style('color', '#FFFFFF')
    fps.style('top', '16px')
    fps.style('right', '16px')
    fps.text('0 FPS')
    ui.root!.add(fps)

    let frames = 0
    let since = performance.now()
    function count() {
        frames++
        const now = performance.now()
        if (now - since < 500) return
        fps.text(`${Math.round((frames * 1000) / (now - since))} FPS`)
        frames = 0
        since = now
    }

    function update() {
        count()
        ui.update()
        ui.draw()
    }
    return { ui, update }
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
