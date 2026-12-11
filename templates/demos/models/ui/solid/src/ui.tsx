import { createSignal, type Element as SolidElement, onSettled } from 'solid-js'
import { ResourcesUI, UI } from 'uno/ui'
import { Image, registerRootComponent, Text, View, type StyleProps } from 'uno/ui/solid'
import { createHud, type Hud } from './hud'
import { BUTTON_LOOKS, BUTTON_SIZE, events, MODELS, type Model, type UIOptions } from './shared'

// The UI of the game, drawn with @uno.build/ui and Solid in front of the scene, in two layers:
// - a HUD without Yoga, a label with the name of the model that follows it on the screen, which
//   the world tells by events, and the frames per second at the top right;
// - over it, a row at the bottom laid out with Yoga and Solid, with a square button that pauses
//   the animation of the model and plays it again, and one that switches between the fox and Michelle.
let ui: UI | undefined
let hud: Hud | undefined

export async function init({ canvas, context, device }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf, which has the ASCII characters.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    resources.registerImage('play', { image: await loadImage('assets/play.png') })
    resources.registerImage('pause', { image: await loadImage('assets/pause.png') })
    ;({ ui } = await UI.create({ resources }))
    hud = await createHud(resources, canvas)
    registerRootComponent(Controls, { ui }).mount({})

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
// it last in each frame, once the scene is submitted: the HUD first, and the buttons over it.
export function update() {
    if (!ui || !hud) return
    hud.update()
    ui.update()
    ui.draw()
}

function Controls() {
    const [paused, setPaused] = createSignal(false)
    // The game starts with the fox, and the button loads the other model.
    const [shown, setShown] = createSignal<Model>('fox')
    // Until the world emits WORLD_SHOWN or WORLD_SHOW_FAILED, the button does nothing.
    const [loading, setLoading] = createSignal(false)
    const other = (): Model => (shown() === 'fox' ? 'michelle' : 'fox')

    onSettled(() => {
        const offShown = events.on('WORLD_SHOWN', ({ model }) => {
            setShown(model)
            setLoading(false)
        })
        const offFailed = events.on('WORLD_SHOW_FAILED', ({ model, error }) => {
            console.error(`Could not load the ${model}:`, error)
            setLoading(false)
        })
        return () => {
            offShown()
            offFailed()
        }
    })

    function togglePause() {
        const next = !paused()
        setPaused(next)
        events.emit(next ? 'UI_PAUSE' : 'UI_PLAY')
    }

    function loadOther() {
        if (loading()) return
        setLoading(true)
        events.emit('UI_SHOW', { model: other() })
    }

    return (
        <View
            style={{
                width: '100%',
                height: '100%',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                alignItems: 'center',
                padding: '32px',
                // So that clicks outside the buttons reach the scene and HUD underneath.
                pointerEvents: 'none',
            }}
        >
            {/* The whole width of the screen, up to 400px on desktop. */}
            <View style={{ width: '100%', maxWidth: '400px', gap: '12px', pointerEvents: 'none' }}>
                <Button style={{ width: BUTTON_SIZE, flexShrink: '0' }} onClick={togglePause}>
                    {paused() ? (
                        <Image
                            src="play"
                            width="28px"
                            height="28px"
                            // So that the click reaches the button.
                            style={{ objectFit: 'fill', pointerEvents: 'none' }}
                        />
                    ) : (
                        <Image
                            src="pause"
                            width="28px"
                            height="28px"
                            // So that the click reaches the button.
                            style={{ objectFit: 'fill', pointerEvents: 'none' }}
                        />
                    )}
                </Button>
                <Button style={{ flexGrow: '1' }} onClick={loadOther}>
                    <Text
                        style={{
                            fontFamily: 'ChangaOne',
                            fontSize: '22px',
                            color: '#FFFFFF',
                            pointerEvents: 'none',
                        }}
                    >
                        {loading() ? 'Loading...' : `Load ${MODELS[other()].name}`}
                    </Text>
                </Button>
            </View>
        </View>
    )
}

function Button(props: { style?: StyleProps; onClick: () => void; children?: SolidElement }) {
    // It lights up with the pointer over it, a mouse, or while pressed, also by a finger.
    const [over, setOver] = createSignal(false)
    const [pressed, setPressed] = createSignal(false)
    const look = () => BUTTON_LOOKS[pressed() || over() ? 'lit' : 'rest']

    return (
        <View
            style={{
                height: BUTTON_SIZE,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '12px',
                backgroundColor: look().background,
                border: look().border,
                ...props.style,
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
            onClick={() => props.onClick()}
        >
            {props.children}
        </View>
    )
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}
