import { createEffect, createMemo, createSignal, type Element as SolidElement } from 'solid-js'
import { VirtualKeyboard } from 'uno'
import type { ResourcesUI } from 'uno/ui'
import { CORE_EVENT } from 'uno/ui/events'
import { Input, registerRootComponent, Text, View, type InputHandle, type StyleProps } from 'uno/ui/solid'
import {
    BUTTON_LOOKS,
    events,
    LIT,
    MODELS,
    type UIOptions,
    type WorldUI,
} from '../shared'
import type { Store } from './index'

type ButtonLook = (typeof BUTTON_LOOKS)[keyof typeof BUTTON_LOOKS]

const WORLD_UI_WIDTH = 320
const WORLD_UI_HEIGHT = 284
const WORLD_UI_DPR = 2
const WORLD_WIDTH = 1.57
const WORLD_HEIGHT = WORLD_WIDTH * (WORLD_UI_HEIGHT / WORLD_UI_WIDTH)
// The border of the inspector panel, lit while it is dragged.
const PANEL_BORDER = '4px solid #FFFFFF2E'
const PANEL_BORDER_DRAGGED = `4px solid ${LIT}`
// The header reaches over the padding of the panel above and beside it, and spaces the title row and
// the divider in it as far as the panel spaces its sections.
const HEADER_STYLE = {
    flexDirection: 'column',
    gap: '13px',
    margin: '-16px -16px 0px',
    padding: '16px 16px 0px',
} as const
// The close button lights up like an active one with the pointer over it.
const CLOSE_LOOKS = {
    rest: BUTTON_LOOKS.rest,
    lit: BUTTON_LOOKS.active,
    active: BUTTON_LOOKS.active,
}

// The inspector panel in 3D world space beside the model, which the engine mounts on a plane in its
// scene: it opens when the model is selected, with an animation stepper, speed input, pause/play,
// and close, and it is dragged by its title bar.
export async function createWorldPanel(
    createWorldUI: NonNullable<UIOptions['createWorldUI']>,
    resources: ResourcesUI,
    store: Store,
) {
    const world = await createWorldUI({
        resources,
        textureWidth: WORLD_UI_WIDTH * WORLD_UI_DPR,
        textureHeight: WORLD_UI_HEIGHT * WORLD_UI_DPR,
        worldWidth: WORLD_WIDTH,
        worldHeight: WORLD_HEIGHT,
    })
    const { ui } = world
    ui.setViewport(WORLD_UI_WIDTH, WORLD_UI_HEIGHT)
    ui.setDevicePixelRatio(WORLD_UI_DPR)
    // Solid updates the UI after each change it makes, and the texture of the plane is drawn again
    // only then, not in each frame.
    ui.events_source.on(CORE_EVENT.UPDATED, () => ui.draw())
    registerRootComponent(Panel, { ui }).mount({ world, store })
}

function Panel(props: { world: WorldUI; store: Store }) {
    const state = () => props.store.state()
    const [dragged, setDragged] = createSignal(false)
    let header: unknown

    // Opens when the model is selected. Closed, it has nothing in it, so that no button stays lit.
    // Through a memo, so that it runs only when the selection changes, not with every change of the
    // state: opened again, the panel goes back where it started.
    const selected = createMemo(() => state().selected)
    createEffect(selected, (selected) => props.world.setVisible(selected))

    return (
        // Inside the JSX, so that it is read again when it changes: the body of a component runs once.
        <>
            {state().selected && (
                <View
                    style={{
                        width: '100%',
                        height: '100%',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        padding: '16px',
                        borderRadius: '18px',
                        backgroundColor: '#0A0C14B3',
                        backgroundImage: 'dots',
                        backgroundSize: '16px 16px',
                        backgroundRepeat: 'repeat',
                        border: dragged() ? PANEL_BORDER_DRAGGED : PANEL_BORDER,
                    }}
                >
                    {/* Header: model title + close button (deselects the model), down to the
                    divider under them. Dragging it, not the close button in it, moves the panel
                    like the title bar of a window, with its border lit. */}
                    <View
                        ref={(node) => (header = node)}
                        style={HEADER_STYLE}
                        onPointerDown={(event) => {
                            if (event.target !== header) return
                            const pointer = event.source_event as PointerEvent
                            if (props.world.startDrag(pointer, () => setDragged(false))) {
                                setDragged(true)
                            }
                        }}
                    >
                        {/* The title row and the divider let the pointer through to the header. */}
                        <View
                            style={{
                                width: '100%',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                pointerEvents: 'none',
                            }}
                        >
                            <Label size="20px">{MODELS[state().shown].name.toUpperCase()}</Label>
                            <Button
                                height="28px"
                                radius="7px"
                                looks={CLOSE_LOOKS}
                                style={{ width: '28px' }}
                                onClick={() => events.emit('UI_SELECT', { selected: false })}
                            >
                                {(look: () => ButtonLook) => (
                                    <Label size="15px" color={look().color}>
                                        X
                                    </Label>
                                )}
                            </Button>
                        </View>

                        <View
                            style={{
                                width: '100%',
                                height: '1px',
                                backgroundColor: '#FFFFFF20',
                                pointerEvents: 'none',
                            }}
                        />
                    </View>

                    <Section heading="ANIMATION">
                        {/* A horizontal `< Animation >` stepper. */}
                        <View
                            style={{
                                width: '100%',
                                height: '44px',
                                padding: '4px',
                                gap: '6px',
                                alignItems: 'center',
                                borderRadius: '10px',
                                backgroundColor: '#FFFFFF1F',
                            }}
                        >
                            <Arrow symbol="<" onClick={() => props.store.stepAnimation(-1)} />
                            <Label size="17px" style={{ flexGrow: '1', textAlign: 'center' }}>
                                {state().animation ?? ''}
                            </Label>
                            <Arrow symbol=">" onClick={() => props.store.stepAnimation(1)} />
                        </View>
                    </Section>

                    <Section heading="SPEED">
                        <SpeedInput speed={state().speed} onChange={(value) => props.store.setSpeed(value)} />
                    </Section>

                    {/* Full-width pause / play button. */}
                    <Button
                        height="42px"
                        radius="10px"
                        active={state().paused}
                        style={{ width: '100%', gap: '8px' }}
                        onClick={() => props.store.togglePause()}
                    >
                        {(look: () => ButtonLook) => (
                            <>
                                <View
                                    style={{
                                        width: '16px',
                                        height: '16px',
                                        backgroundSize: '100% 100%',
                                        backgroundImage: state().paused ? 'play-dark' : 'pause',
                                        pointerEvents: 'none',
                                    }}
                                />
                                <Label size="17px" color={look().color}>
                                    {state().paused ? 'Play' : 'Pause'}
                                </Label>
                            </>
                        )}
                    </Button>
                </View>
            )}
        </>
    )
}

function parseSpeed(value: string) {
    const trimmed = value.trim().replace(',', '.')
    if (!trimmed) return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

// Editable playback speed field backed by VirtualKeyboard so typing works across web and native.
function SpeedInput(props: { speed: number; onChange: (speed: number) => void }) {
    let input: InputHandle | undefined
    let editing = false
    let draftValue = String(props.speed)
    const [draft, setDraft] = createSignal(draftValue)
    const [focused, setFocused] = createSignal(false)
    const [over, setOver] = createSignal(false)
    const [selection, setSelection] = createSignal<readonly [number, number] | undefined>(undefined)

    createEffect(
        () => undefined,
        () => () => {
            if (!editing) return
            editing = false
            VirtualKeyboard.close()
        },
    )

    function commit(value: string) {
        const parsed = parseSpeed(value)
        if (parsed !== undefined) props.onChange(parsed)
    }

    function handleFocus() {
        const initial = String(props.speed)
        draftValue = initial
        setDraft(initial)
        setSelection(undefined)
        setFocused(true)
        editing = true
        VirtualKeyboard.open({
            appearance: 'dark',
            input_value: initial,
            input_placeholder: '1',
            keyboard_mode: 'decimal',
            keyboard_enter_key_hint: 'done',
            onInputChange(next) {
                draftValue = next
                setDraft(next)
                const parsed = parseSpeed(next)
                if (parsed !== undefined) props.onChange(parsed)
            },
            onInputSelectionChange({ start, end }) {
                setSelection([start, end])
            },
            onInputSubmit(submitted) {
                editing = false
                commit(submitted)
                input?.blur()
            },
            onInputBlur(blurred) {
                editing = false
                commit(blurred)
                input?.blur()
            },
        })
    }

    function handleBlur() {
        setFocused(false)
        setSelection(undefined)
        if (!editing) return
        editing = false
        commit(draftValue)
        VirtualKeyboard.close()
    }

    const look = () => BUTTON_LOOKS[focused() || over() ? 'lit' : 'rest']

    return (
        <Input
            ref={(handle) => (input = handle)}
            value={focused() ? draft() : String(props.speed)}
            placeholder="1"
            placeholderTextColor="#FFFFFF66"
            selection={selection()}
            selectionColor="#FFFFFF44"
            style={{
                width: '100%',
                height: '38px',
                padding: '0px 12px',
                borderRadius: '9px',
                backgroundColor: look().background,
                border: look().border,
                fontFamily: 'ChangaOne',
                fontSize: '16px',
                color: look().color,
            }}
            onFocus={handleFocus}
            onBlur={handleBlur}
            onPointerOver={() => setOver(true)}
            onPointerOut={() => setOver(false)}
            onPointerCancel={() => setOver(false)}
        />
    )
}

// A heading over the controls of a section of the panel.
function Section(props: { heading: string; children?: SolidElement }) {
    return (
        <View style={{ width: '100%', flexDirection: 'column', gap: '6px' }}>
            <Label size="12px" color="#FFFFFF88">
                {props.heading}
            </Label>
            {props.children}
        </View>
    )
}

function Arrow(props: { symbol: '<' | '>'; onClick: () => void }) {
    return (
        <Button
            height="36px"
            radius="7px"
            style={{ width: '36px', flexShrink: '0' }}
            onClick={() => props.onClick()}
        >
            {(look: () => ButtonLook) => (
                <Label size="17px" color={look().color}>
                    {props.symbol}
                </Label>
            )}
        </Button>
    )
}

// Text in ChangaOne that lets the clicks through to the button under it.
function Label(props: {
    size: string
    color?: string
    style?: StyleProps
    children?: SolidElement
}) {
    return (
        <Text
            style={{
                fontFamily: 'ChangaOne',
                fontSize: props.size,
                color: props.color ?? '#FFFFFF',
                pointerEvents: 'none',
                ...props.style,
            }}
        >
            {props.children}
        </Text>
    )
}

// A button that lights up with the pointer over it, a mouse, or while pressed, also by a finger,
// and with the look of an active one while active; its children take the colors of its look.
function Button(props: {
    height: string
    radius: string
    looks?: { rest: ButtonLook; lit: ButtonLook; active: ButtonLook }
    active?: boolean
    style?: StyleProps
    onClick: () => void
    children?: (look: () => ButtonLook) => SolidElement
}) {
    const [over, setOver] = createSignal(false)
    const [pressed, setPressed] = createSignal(false)
    const look = () =>
        (props.looks ?? BUTTON_LOOKS)[
            props.active ? 'active' : pressed() || over() ? 'lit' : 'rest'
        ]

    return (
        <View
            style={{
                height: props.height,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: props.radius,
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
            {props.children?.(look)}
        </View>
    )
}
