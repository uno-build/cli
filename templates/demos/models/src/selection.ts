import { events } from './game'

// How far the pointer can move between going down and up, in CSS pixels, for a click: farther, it
// is a drag that turns the camera.
const CLICK_DISTANCE = 5

// Whether the model is lit: while the mouse is over it or its label, and once a click or a tap on
// either selects it, until another one. A finger has no hover, and a drag that turns the camera is
// not a click. Another model shown starts unlit. hits tells whether the pointer at these CSS pixels
// of the canvas is on the model, which only the engine knows; update() emits WORLD_LIT when it
// lights up or is no longer lit, once a frame at most.
export function createSelection(
    canvas: HTMLCanvasElement,
    hits: (x: number, y: number) => boolean,
) {
    let hovered = false
    let selected = false
    // The type of the pointer over the label of the model, if any.
    let label: string | undefined
    let lit = false

    events.on('WORLD_SHOWN', () => (hovered = selected = false))
    events.on('UI_LABEL_OVER', ({ pointerType }) => (label = pointerType))
    events.on('UI_LABEL_OUT', () => (label = undefined))
    events.on('UI_LABEL_CLICK', () => (selected = !selected))

    canvas.addEventListener('pointermove', (event: PointerEvent) => {
        if (event.pointerType !== 'mouse') return
        hovered = hits(event.offsetX, event.offsetY)
    })
    canvas.addEventListener('pointerleave', () => {
        hovered = false
    })
    let down: { x: number; y: number } | undefined
    canvas.addEventListener('pointerdown', (event: PointerEvent) => {
        down = { x: event.offsetX, y: event.offsetY }
    })
    canvas.addEventListener('pointerup', (event: PointerEvent) => {
        if (!down) return
        const moved = Math.hypot(event.offsetX - down.x, event.offsetY - down.y)
        down = undefined
        // A click on the label is not one on the model behind it too. The UI listens to the canvas
        // after this, made before ui.init(), so it tells that the pointer is over the label before
        // the pointerup: on the pointermove before it with a mouse, and on the pointerdown with a
        // finger, and that it is out after it.
        if (label) return
        if (moved < CLICK_DISTANCE && hits(event.offsetX, event.offsetY)) selected = !selected
    })

    return {
        // Whether the model is lit, as WORLD_LIT last said.
        get lit() {
            return lit
        },
        update() {
            const next = hovered || selected || label === 'mouse'
            if (next === lit) return
            lit = next
            events.emit('WORLD_LIT', { lit })
        },
    }
}
