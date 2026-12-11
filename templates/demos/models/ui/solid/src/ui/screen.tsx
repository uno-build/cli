import { createSignal } from 'solid-js'
import { Text, View } from 'uno/ui/solid'
import { BUTTON_LOOKS, BUTTON_SIZE, MODELS, type Model } from '../shared'
import type { Store } from './index'

// The look of a model of the toggle at rest: clear while another one is shown, and black while
// shown.
const TOGGLE_REST_HIDDEN = {
    background: '#00000000',
    border: '2px solid #00000000',
    color: '#FFFFFF88',
}
const TOGGLE_REST_SHOWN = {
    background: '#000000',
    border: '2px solid #00000000',
    color: '#FFFFFF',
}

// The controls in 2D screen space, laid out with Yoga: a Fox / Michelle model toggle at the bottom.
export function Controls(props: { store: Store }) {
    return (
        <View
            style={{
                width: '100%',
                height: '100%',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                alignItems: 'center',
                padding: '32px',
                // So that clicks outside the toggle reach the scene and HUD underneath.
                pointerEvents: 'none',
            }}
        >
            {/* Segmented Fox / Michelle toggle with icons, up to 400px on desktop. */}
            <View
                style={{
                    width: '100%',
                    maxWidth: '400px',
                    height: BUTTON_SIZE,
                    padding: '4px',
                    gap: '4px',
                    borderRadius: '12px',
                    backgroundColor: '#00000066',
                    border: '1px solid #FFFFFF22',
                }}
            >
                {(Object.keys(MODELS) as Model[]).map((model) => (
                    <ModelButton model={model} store={props.store} />
                ))}
            </View>
        </View>
    )
}

// A model of the toggle: it shows the model, or selects it while shown, and deselects it while
// selected. It lights up with the pointer over it, a mouse, or while pressed, also by a finger.
function ModelButton(props: { model: Model; store: Store }) {
    const [over, setOver] = createSignal(false)
    const [pressed, setPressed] = createSignal(false)
    const isShown = () => props.store.state().shown === props.model
    const isSelected = () => isShown() && props.store.state().selected
    const isLoading = () => props.store.state().loading === props.model
    const look = () =>
        isSelected()
            ? BUTTON_LOOKS.active
            : pressed() || over()
              ? BUTTON_LOOKS.lit
              : isShown()
                ? TOGGLE_REST_SHOWN
                : TOGGLE_REST_HIDDEN

    return (
        <View
            style={{
                height: '100%',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '8px',
                flexGrow: '1',
                flexBasis: '0px',
                gap: '8px',
                backgroundColor: look().background,
                border: look().border,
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
            onClick={() => props.store.selectModel(props.model)}
        >
            <View
                style={{
                    width: '20px',
                    height: '20px',
                    backgroundSize: '100% 100%',
                    pointerEvents: 'none',
                    display: isLoading() ? 'none' : 'flex',
                    backgroundImage: isSelected() ? `${props.model}-dark` : props.model,
                }}
            />
            <Text
                style={{
                    fontFamily: 'ChangaOne',
                    fontSize: '18px',
                    color: look().color,
                    pointerEvents: 'none',
                }}
            >
                {isLoading() ? 'Loading...' : MODELS[props.model].name}
            </Text>
        </View>
    )
}
