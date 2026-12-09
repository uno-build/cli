import { ResourcesUI, UI } from 'uno/ui'
import { events, LIT, type Model, type UIOptions } from './shared'

// The UI of the game, drawn with @uno.build/ui in front of the scene, in two layers:
// - a HUD without Yoga, a label with the name of the model that follows it on the screen, which
//   the world tells by events, and the frames per second at the top right;
// - over it, a row at the bottom laid out with Yoga, with a square button that pauses the animation
//   of the model and plays it again, and one that switches between the fox and Michelle.
let ui: UI | undefined
let hud: Hud | undefined

const NAMES: Record<Model, string> = { fox: 'Fox', michelle: 'Michelle' }
// The height of the buttons, and the width of the square one.
const SIZE = '56px'
// The look of the buttons: black at 80% at rest, and opaque with a lit border with the pointer over
// them or pressed, like the outline of a model. The border is drawn over the background, so at rest
// it is clear: the background under it is already black at 80%, and a black one over it would be
// darker.
const LOOKS = {
    rest: { background: '#000000CC', border: '2px solid #00000000' },
    lit: { background: '#000000', border: `2px solid ${LIT}` },
}

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}

export async function init({ canvas, context, device }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf, which has the ASCII characters.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    resources.registerImage('play', { image: await loadImage('assets/play.png') })
    resources.registerImage('pause', { image: await loadImage('assets/pause.png') })
    ;({ ui } = await UI.create({ resources }))
    hud = await createHud(resources)

    const root = ui.root!
    root.style('flexDirection', 'column')
    root.style('justifyContent', 'flex-end')
    root.style('alignItems', 'center')
    root.style('padding', '32px')

    // The whole width of the screen, up to 400px on desktop.
    const row = ui.create()!
    row.style('width', '100%')
    row.style('maxWidth', '400px')
    row.style('gap', '12px')
    root.add(row)

    function button() {
        const node = ui!.create()!
        node.style('height', SIZE)
        node.style('alignItems', 'center')
        node.style('justifyContent', 'center')
        node.style('borderRadius', '12px')
        row.add(node)
        // It lights up with the pointer over it, a mouse, or while pressed, also by a finger.
        let over = false
        let pressed = false
        const light = () => {
            const look = LOOKS[pressed || over ? 'lit' : 'rest']
            node.style('backgroundColor', look.background)
            node.style('border', look.border)
        }
        light()
        node.on('pointerover', () => ((over = true), light()))
        node.on('pointerout', () => ((over = pressed = false), light()))
        node.on('pointerdown', () => ((pressed = true), light()))
        node.on('pointerup', () => ((pressed = false), light()))
        node.on('pointercancel', () => ((over = pressed = false), light()))
        return node
    }

    const pause = button()
    pause.style('width', SIZE)
    pause.style('flexShrink', '0')
    const icon = ui.create()!
    icon.style('width', '28px')
    icon.style('height', '28px')
    icon.style('backgroundImage', 'pause')
    icon.style('backgroundSize', '100% 100%')
    // So that the click reaches the button.
    icon.style('pointerEvents', 'none')
    pause.add(icon)
    let paused = false
    pause.on('click', () => {
        paused = !paused
        events.emit(paused ? 'UI_PAUSE' : 'UI_PLAY')
        icon.style('backgroundImage', paused ? 'play' : 'pause')
    })

    const load = button()
    load.style('flexGrow', '1')
    const label = ui.create()!
    label.style('fontFamily', 'ChangaOne')
    label.style('fontSize', '22px')
    label.style('color', '#FFFFFF')
    label.style('pointerEvents', 'none')
    load.add(label)

    // The game starts with the fox, and the button loads the other model.
    let shown: Model = 'fox'
    const other = () => (shown === 'fox' ? 'michelle' : 'fox')
    label.text(`Load ${NAMES[other()]}`)
    // Until the world emits WORLD_SHOWN or WORLD_SHOW_FAILED, the button does nothing.
    let loading = false
    load.on('click', () => {
        if (loading) return
        loading = true
        label.text('Loading...')
        events.emit('UI_SHOW', { model: other() })
    })
    events.on('WORLD_SHOWN', ({ model }) => {
        shown = model
        label.text(`Load ${NAMES[other()]}`)
        loading = false
    })
    events.on('WORLD_SHOW_FAILED', ({ model, error }) => {
        console.error(`Could not load the ${model}:`, error)
        label.text(`Load ${NAMES[other()]}`)
        loading = false
    })

    function resize() {
        for (const layer of [hud!.ui, ui!]) {
            layer.setViewport(canvas.clientWidth, canvas.clientHeight)
            layer.setDevicePixelRatio(devicePixelRatio)
        }
    }
    resize()
    window.addEventListener('resize', resize)
}

type Hud = Awaited<ReturnType<typeof createHud>>

// The label over the model, like a tooltip: white text on a black box with round corners and an
// arrow under it, at 80% unless lit. Without Yoga every node is placed by hand, absolute inside its
// parent: the box takes the size of the text, and it moves with translate, which does not lay
// anything out again.
const PADDING_X = 12
const PADDING_Y = 6
const ARROW = 10
// The arrow is a square turned 45°, as wide as its diagonal.
const DIAGONAL = ARROW * Math.SQRT2
const OPACITY = 0.8

async function createHud(resources: ResourcesUI) {
    const { ui } = await UI.create({ resources, yoga: false })
    const box = ui.create()!
    box.style('backgroundColor', '#000000')
    box.style('borderRadius', '8px')
    box.style('opacity', OPACITY)
    // Hidden until the world tells where it goes.
    box.style('display', 'none')
    // The opacity of each node multiplies that of its parent, and each one is drawn on its own: the
    // half of the arrow over the box would be darker. So the arrow is cut to the half under it, by
    // a node as wide as the arrow and half as tall, which hides what is out of it.
    const tail = ui.create()!
    tail.style('width', `${DIAGONAL}px`)
    tail.style('height', `${DIAGONAL / 2}px`)
    tail.style('overflow', 'hidden')
    const arrow = ui.create()!
    arrow.style('width', `${ARROW}px`)
    arrow.style('height', `${ARROW}px`)
    arrow.style('backgroundColor', '#000000')
    arrow.style('rotate', 45)
    // Its middle on the top of the tail, so that the half under it shows.
    arrow.style('left', `${(DIAGONAL - ARROW) / 2}px`)
    arrow.style('top', `${-ARROW / 2}px`)
    tail.add(arrow)
    // So that the pointer over the arrow and the text is over the box.
    tail.style('pointerEvents', 'none')
    arrow.style('pointerEvents', 'none')
    const text = ui.create()!
    text.style('fontFamily', 'ChangaOne')
    text.style('fontSize', '16px')
    text.style('color', '#FFFFFF')
    text.style('left', `${PADDING_X}px`)
    text.style('top', `${PADDING_Y}px`)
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

    let width = 0
    let height = 0
    // A text without a size takes that of its text, which the layout of update() measures.
    events.on('WORLD_SHOWN', ({ model }) => {
        text.text(NAMES[model])
        // Shown while it measures: under a hidden box the text has no size. place() hides it again
        // if the model is out of the view.
        box.style('display', 'unset')
        ui.update()
        // In whole pixels, so that the bottom of the box meets the arrow with no line between them.
        width = Math.round((text.layout.width ?? 0) + PADDING_X * 2)
        height = Math.round((text.layout.height ?? 0) + PADDING_Y * 2)
        box.style('width', `${width}px`)
        box.style('height', `${height}px`)
        // Under the bottom, at the middle, so that it looks like a point.
        tail.style('left', `${(width - DIAGONAL) / 2}px`)
        tail.style('top', `${height}px`)
        place()
    })

    // Lit, the label takes the color of the outline of the model, with black text, and is opaque.
    events.on('WORLD_LIT', ({ lit }) => {
        box.style('opacity', lit ? 1 : OPACITY)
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
        box.style('translateY', Math.round(top.y - height - ARROW))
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

// Applies the changes to the UI and draws it over what the frame has drawn so far, so main.ts calls
// it last in each frame, once the scene is submitted: the HUD first, and the buttons over it.
export function update() {
    if (!ui || !hud) return
    hud.update()
    ui.update()
    ui.draw()
}
