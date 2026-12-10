import { createSignal, type Element as SolidElement, onSettled } from 'solid-js'
import { ResourcesUI, UI } from 'uno/ui'
import { Image, registerRootComponent, Text, View, type StyleProps } from 'uno/ui/solid'
import {
    BUTTON_LOOKS,
    BUTTON_SIZE,
    events,
    LABEL_ARROW,
    LABEL_DIAGONAL,
    LABEL_OPACITY,
    LABEL_PADDING_X,
    LABEL_PADDING_Y,
    LIT,
    MODELS,
    type Model,
    type UIOptions,
} from './shared'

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

type Hud = Awaited<ReturnType<typeof createHud>>

// The label over the model, like a tooltip: white text on a black box with round corners and an
// arrow under it, at 80% unless lit. Without Yoga every node is placed by hand, absolute inside its
// parent: the box takes the size of the text, and it moves with translate, which does not lay
// anything out again.
async function createHud(resources: ResourcesUI, canvas: HTMLCanvasElement) {
    const { ui } = await UI.create({ resources, yoga: false })
    const box = ui.create()!
    box.style('backgroundColor', '#000000')
    box.style('borderRadius', '8px')
    box.style('opacity', LABEL_OPACITY)
    // Hidden until the world tells where it goes.
    box.style('display', 'none')
    // The opacity of each node multiplies that of its parent, and each one is drawn on its own: the
    // half of the arrow over the box would be darker. So the arrow is cut to the half under it, by
    // a node as wide as the arrow and half as tall, which hides what is out of it.
    const tail = ui.create()!
    tail.style('width', `${LABEL_DIAGONAL}px`)
    tail.style('height', `${LABEL_DIAGONAL / 2}px`)
    tail.style('overflow', 'hidden')
    const arrow = ui.create()!
    arrow.style('width', `${LABEL_ARROW}px`)
    arrow.style('height', `${LABEL_ARROW}px`)
    arrow.style('backgroundColor', '#000000')
    arrow.style('rotate', 45)
    // Its middle on the top of the tail, so that the half under it shows.
    arrow.style('left', `${(LABEL_DIAGONAL - LABEL_ARROW) / 2}px`)
    arrow.style('top', `${-LABEL_ARROW / 2}px`)
    tail.add(arrow)
    // So that the pointer over the arrow and the text is over the box.
    tail.style('pointerEvents', 'none')
    arrow.style('pointerEvents', 'none')
    const text = ui.create()!
    text.style('fontFamily', 'ChangaOne')
    text.style('fontSize', '16px')
    text.style('color', '#FFFFFF')
    text.style('left', `${LABEL_PADDING_X}px`)
    text.style('top', `${LABEL_PADDING_Y}px`)
    text.style('pointerEvents', 'none')
    box.add(tail)
    box.add(text)
    ui.root!.add(box)
    // The label is part of the model: the mouse over it lights the model, and a click or a tap on
    // it selects the model, as on the model itself.
    box.on('pointerover', (event) =>
        events.emit('UI_LABEL_OVER', { pointerType: event.source_event.pointerType }),
    )
    box.on('pointerout', () => events.emit('UI_LABEL_OUT'))
    box.on('click', () => events.emit('UI_LABEL_CLICK'))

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

    // Snaps a CSS y coordinate to whole physical pixels of the canvas, so that the bottom of the
    // box and the top of the arrow clip meet on a pixel boundary with no line between them.
    function snapY(value: number) {
        const scale = canvas.clientHeight ? canvas.height / canvas.clientHeight : devicePixelRatio
        return Math.round(value * scale) / scale
    }

    let width = 0
    let height = 0
    // A text without a size takes that of its text, which the layout of update() measures.
    events.on('WORLD_SHOWN', ({ model }) => {
        text.text(MODELS[model].name)
        // Shown while it measures: under a hidden box the text has no size. place() hides it again
        // if the model is out of the view.
        box.style('display', 'unset')
        ui.update()
        width = Math.round((text.layout.width ?? 0) + LABEL_PADDING_X * 2)
        height = snapY((text.layout.height ?? 0) + LABEL_PADDING_Y * 2)
        box.style('width', `${width}px`)
        box.style('height', `${height}px`)
        // Under the bottom, at the middle, so that it looks like a point.
        tail.style('left', `${(width - LABEL_DIAGONAL) / 2}px`)
        tail.style('top', `${height}px`)
        place()
    })

    // Lit, the label takes the color of the outline of the model, with black text, and is opaque.
    events.on('WORLD_LIT', ({ lit }) => {
        box.style('opacity', lit ? 1 : LABEL_OPACITY)
        box.style('backgroundColor', lit ? LIT : '#000000')
        arrow.style('backgroundColor', lit ? LIT : '#000000')
        text.style('color', lit ? '#000000' : '#FFFFFF')
    })

    // Centered over the top of the model, with the point of the arrow a little above it, and again
    // when the label changes its size.
    let top: { x: number; y: number } | undefined
    function place() {
        box.style('display', top ? 'unset' : 'none')
        if (!top) return
        box.style('translateX', Math.round(top.x - width / 2))
        // Place the seam (translateY + height) on a physical pixel boundary, even after zoom/resize.
        box.style('translateY', snapY(top.y - LABEL_ARROW) - height)
    }
    events.on('WORLD_LABEL_MOVED', (event) => {
        top = event.top
        place()
    })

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
