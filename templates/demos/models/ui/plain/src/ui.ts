import { ResourcesUI, UI } from 'uno/ui'
import { LIT, type Frame, type Model, type UIOptions } from './game'

// The UI of the game, drawn with @uno.build/ui in front of the scene, in two layers:
// - a HUD without Yoga, a label with the name of the model that follows it on the screen, which
//   main.ts tells in each frame, and the frames per second at the top right;
// - over it, a row at the bottom laid out with Yoga, with a square button that pauses the animation
//   of the model and plays it again, and one that switches between the fox and Michelle.
let ui: UI | undefined
let hud: Hud | undefined

const NAMES: Record<Model, string> = { fox: 'Fox', michelle: 'Michelle' }
// The height of the buttons, and the width of the square one.
const SIZE = '56px'
// The background of the buttons: at rest, and opaque with the pointer over them or pressed.
const COLORS = { rest: '#00000080', hover: '#000000', pressed: '#000000' }

async function loadImage(url: string) {
    return createImageBitmap(await (await fetch(url)).blob())
}

export async function init({ canvas, context, device, events }: UIOptions) {
    const resources = await ResourcesUI.create({ canvas, context, device })
    // A font atlas made with npx @uno.build/fonts ChangaOne.ttf, which has the ASCII characters.
    const data = await fetch('assets/ChangaOne.json').then((response) => response.json())
    resources.registerFont('ChangaOne', { image: await loadImage('assets/ChangaOne.png'), data })
    resources.registerImage('play', { image: await loadImage('assets/play.png') })
    resources.registerImage('pause', { image: await loadImage('assets/pause.png') })
    ;({ ui } = await UI.create({ resources }))
    hud = await createHud(resources, events)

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
        node.style('backgroundColor', COLORS.rest)
        node.style('border', '2px solid #000000')
        node.style('borderRadius', '12px')
        row.add(node)
        // Turns opaque with the pointer over it, a mouse, or while pressed, also by a finger.
        let over = false
        let pressed = false
        const light = () =>
            node.style('backgroundColor', COLORS[pressed ? 'pressed' : over ? 'hover' : 'rest'])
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
        events.emit(paused ? 'pause' : 'play')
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
    // Until the engine emits shown or showFailed, the button does nothing.
    let loading = false
    load.on('click', () => {
        if (loading) return
        loading = true
        label.text('Loading...')
        events.emit('show', { model: other() })
    })
    events.on('shown', ({ model }) => {
        shown = model
        label.text(`Load ${NAMES[other()]}`)
        loading = false
    })
    events.on('showFailed', ({ model, error }) => {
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
// arrow under it. Without Yoga every node is placed by hand, absolute inside its parent: the box
// takes the size of the text, and it moves with translate, which does not lay anything out again.
const PADDING_X = 12
const PADDING_Y = 6
const ARROW = 10

async function createHud(resources: ResourcesUI, events: UIOptions['events']) {
    const { ui } = await UI.create({ resources, yoga: false })
    const box = ui.create()!
    box.style('backgroundColor', '#000000')
    box.style('borderRadius', '8px')
    const arrow = ui.create()!
    arrow.style('width', `${ARROW}px`)
    arrow.style('height', `${ARROW}px`)
    arrow.style('backgroundColor', '#000000')
    arrow.style('rotate', 45)
    // So that the pointer over the arrow and the text is over the box.
    arrow.style('pointerEvents', 'none')
    const text = ui.create()!
    text.style('fontFamily', 'ChangaOne')
    text.style('fontSize', '16px')
    text.style('color', '#FFFFFF')
    text.style('left', `${PADDING_X}px`)
    text.style('top', `${PADDING_Y}px`)
    text.style('pointerEvents', 'none')
    box.add(arrow)
    box.add(text)
    ui.root!.add(box)
    // The label is part of the model: the mouse over it lights the model, and a click or a tap on
    // it selects the model, as on the model itself.
    box.on('pointerover', (event) =>
        events.emit('labelOver', { pointerType: event.source_event.pointerType }),
    )
    box.on('pointerout', () => events.emit('labelOut'))
    box.on('click', () => events.emit('labelClick'))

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

    let model: Model | undefined
    let width = 0
    let height = 0
    // A text without a size takes that of its text, which the layout of update() measures.
    function setModel(next: Model) {
        model = next
        text.text(NAMES[next])
        ui.update()
        width = (text.layout.width ?? 0) + PADDING_X * 2
        height = (text.layout.height ?? 0) + PADDING_Y * 2
        box.style('width', `${width}px`)
        box.style('height', `${height}px`)
        // Half out of the bottom, at the middle, so that it looks like a point.
        arrow.style('left', `${(width - ARROW) / 2}px`)
        arrow.style('top', `${height - ARROW / 2}px`)
    }

    // Lit, the label takes the color of the outline of the model, with black text.
    let lit = false
    function setLit(next: boolean) {
        lit = next
        box.style('backgroundColor', lit ? LIT : '#000000')
        arrow.style('backgroundColor', lit ? LIT : '#000000')
        text.style('color', lit ? '#000000' : '#FFFFFF')
    }

    function update({ model: shown, top, lit: next }: Frame) {
        count()
        if (shown !== model) setModel(shown)
        if (next !== lit) setLit(next)
        box.style('display', top ? 'unset' : 'none')
        if (top) {
            // Centered over the top of the model, with the point of the arrow a little above it.
            box.style('translateX', top.x - width / 2)
            box.style('translateY', top.y - height - ARROW)
        }
        ui.update()
        ui.draw()
    }
    return { ui, update }
}

// Applies the changes to the UI and draws it over what the frame has drawn so far, so main.ts calls
// it last in each frame, once the scene is submitted: the HUD first, and the buttons over it.
export function update(frame: Frame) {
    if (!ui || !hud) return
    hud.update(frame)
    ui.update()
    ui.draw()
}
