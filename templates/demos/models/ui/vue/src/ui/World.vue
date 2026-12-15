<script lang="ts">
import type { ResourcesUI } from 'uno/ui'
import { CORE_EVENT } from 'uno/ui/events'
import type { UIOptions } from '../shared'

const WORLD_UI_WIDTH = 320
const WORLD_UI_HEIGHT = 284
const WORLD_UI_DPR = 2
const WORLD_WIDTH = 1.57
const WORLD_HEIGHT = WORLD_WIDTH * (WORLD_UI_HEIGHT / WORLD_UI_WIDTH)

// The plane in 3D world space beside the model that the engine mounts in its scene, for index.ts
// to mount the panel in. Vue updates its UI after each change it makes, and the texture of the
// plane is drawn again only then, not in each frame.
export async function createWorldPlane(
    createWorldUI: NonNullable<UIOptions['createWorldUI']>,
    resources: ResourcesUI,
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
    ui.events_source.on(CORE_EVENT.UPDATED, () => ui.draw())
    return world
}
</script>

<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import { VirtualKeyboard } from 'uno'
import { Input, Text, View, type InputHandle, type NodeHandle } from 'uno/ui/vue'
import { BUTTON_LOOKS, events, LIT, MODELS, type WorldUI } from '../shared'
import type { Store } from './index'

// The inspector panel on that plane: it opens when the model is selected, with an animation
// stepper, speed input, pause/play, and close, and it is dragged by its title bar.
const { world, store } = defineProps<{ world: WorldUI; store: Store }>()
const state = store.state

type ButtonLooks = Record<'rest' | 'lit' | 'active', (typeof BUTTON_LOOKS)['rest']>

// The border of the panel, lit while it is dragged.
const PANEL_BORDER = '4px solid #FFFFFF2E'
const PANEL_BORDER_DRAGGED = `4px solid ${LIT}`
// The close button lights up like an active one with the pointer over it.
const CLOSE_LOOKS = {
    rest: BUTTON_LOOKS.rest,
    lit: BUTTON_LOOKS.active,
    active: BUTTON_LOOKS.active,
}

// Each button lights up with the pointer over it, a mouse, or while pressed, also by a finger, and
// with the look of an active one while active.
const over = ref<string | null>(null)
const pressed = ref<string | null>(null)
const dragged = ref(false)
const header = ref<NodeHandle | null>(null)
const speedInput = ref<InputHandle | null>(null)
const speedDraft = ref(String(state.speed))
const speedFocused = ref(false)
const speedSelection = ref<readonly [number, number] | undefined>()
let editingSpeed = false

function parseSpeed(value: string) {
    const trimmed = value.trim().replace(',', '.')
    if (!trimmed) return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function commitSpeed(value: string) {
    const parsed = parseSpeed(value)
    if (parsed !== undefined) store.setSpeed(parsed)
}

function closeSpeedKeyboard() {
    if (!editingSpeed) return
    editingSpeed = false
    VirtualKeyboard.close()
}

// Opens when the model is selected, and closes with no button lit or keyboard open.
watch(
    () => state.selected,
    (selected) => {
        if (!selected) {
            over.value = pressed.value = null
            speedFocused.value = false
            speedSelection.value = undefined
            closeSpeedKeyboard()
        }
        world.setVisible(selected)
    },
    { immediate: true },
)

onUnmounted(closeSpeedKeyboard)

function handleSpeedFocus() {
    const initial = String(state.speed)
    speedDraft.value = initial
    speedSelection.value = undefined
    speedFocused.value = true
    editingSpeed = true
    VirtualKeyboard.open({
        appearance: 'dark',
        input_value: initial,
        input_placeholder: '1',
        keyboard_mode: 'decimal',
        keyboard_enter_key_hint: 'done',
        onInputChange(next) {
            speedDraft.value = next
            const parsed = parseSpeed(next)
            if (parsed !== undefined) store.setSpeed(parsed)
        },
        onInputSelectionChange({ start, end }) {
            speedSelection.value = [start, end]
        },
        onInputSubmit(submitted) {
            editingSpeed = false
            commitSpeed(submitted)
            speedInput.value?.blur()
        },
        onInputBlur(blurred) {
            editingSpeed = false
            commitSpeed(blurred)
            speedInput.value?.blur()
        },
    })
}

function handleSpeedBlur() {
    speedFocused.value = false
    speedSelection.value = undefined
    if (!editingSpeed) return
    editingSpeed = false
    commitSpeed(speedDraft.value)
    VirtualKeyboard.close()
}

function speedInputStyle() {
    const { background, border, color } =
        BUTTON_LOOKS[speedFocused.value || over.value === 'speed' ? 'lit' : 'rest']
    return { backgroundColor: background, border, color }
}

function look(id: string, active = false, looks: ButtonLooks = BUTTON_LOOKS) {
    return looks[active ? 'active' : pressed.value === id || over.value === id ? 'lit' : 'rest']
}

function buttonStyle(id: string, active = false, looks?: ButtonLooks) {
    const { background, border } = look(id, active, looks)
    return { backgroundColor: background, border }
}

function clearPointer(id: string) {
    if (over.value === id) over.value = null
    if (pressed.value === id) pressed.value = null
}

// Dragging the header, not the close button in it, moves the panel like the title bar of a window,
// with its border lit.
function startDrag(event: { target: unknown; source_event: unknown }) {
    if (event.target !== header.value?.nodes.main) return
    if (world.startDrag(event.source_event as PointerEvent, () => (dragged.value = false))) {
        dragged.value = true
    }
}
</script>

<template>
    <View
        v-if="state.selected"
        class="panel"
        :style="{ border: dragged ? PANEL_BORDER_DRAGGED : PANEL_BORDER }"
    >
        <!-- Header: model title + close button (deselects the model), down to the divider. -->
        <View ref="header" class="header" @pointerdown="startDrag">
            <View class="title-row">
                <Text class="label title">{{ MODELS[state.shown].name.toUpperCase() }}</Text>
                <View
                    class="button close"
                    :style="buttonStyle('close', false, CLOSE_LOOKS)"
                    @pointerover="over = 'close'"
                    @pointerout="clearPointer('close')"
                    @pointerdown="pressed = 'close'"
                    @pointerup="pressed === 'close' && (pressed = null)"
                    @pointercancel="clearPointer('close')"
                    @click="events.emit('UI_SELECT', { selected: false })"
                >
                    <Text
                        class="label close-text"
                        :style="{ color: look('close', false, CLOSE_LOOKS).color }"
                    >
                        X
                    </Text>
                </View>
            </View>

            <View class="divider" />
        </View>

        <View class="section">
            <Text class="label heading">ANIMATION</Text>
            <!-- A horizontal `< Animation >` stepper. -->
            <View class="stepper">
                <View
                    class="button arrow"
                    :style="buttonStyle('prev')"
                    @pointerover="over = 'prev'"
                    @pointerout="clearPointer('prev')"
                    @pointerdown="pressed = 'prev'"
                    @pointerup="pressed === 'prev' && (pressed = null)"
                    @pointercancel="clearPointer('prev')"
                    @click="store.stepAnimation(-1)"
                >
                    <Text class="label step" :style="{ color: look('prev').color }">&lt;</Text>
                </View>
                <Text class="label step animation">{{ state.animation ?? '' }}</Text>
                <View
                    class="button arrow"
                    :style="buttonStyle('next')"
                    @pointerover="over = 'next'"
                    @pointerout="clearPointer('next')"
                    @pointerdown="pressed = 'next'"
                    @pointerup="pressed === 'next' && (pressed = null)"
                    @pointercancel="clearPointer('next')"
                    @click="store.stepAnimation(1)"
                >
                    <Text class="label step" :style="{ color: look('next').color }">&gt;</Text>
                </View>
            </View>
        </View>

        <View class="section">
            <Text class="label heading">SPEED</Text>
            <Input
                ref="speedInput"
                class="speed-input"
                :value="speedFocused ? speedDraft : String(state.speed)"
                placeholder="1"
                placeholder-text-color="#FFFFFF66"
                :selection="speedSelection"
                selection-color="#FFFFFF44"
                :style="speedInputStyle()"
                @focus="handleSpeedFocus"
                @blur="handleSpeedBlur"
                @pointerover="over = 'speed'"
                @pointerout="clearPointer('speed')"
                @pointercancel="clearPointer('speed')"
            />
        </View>

        <!-- Full-width pause / play button. -->
        <View
            class="button pause"
            :style="buttonStyle('pause', state.paused)"
            @pointerover="over = 'pause'"
            @pointerout="clearPointer('pause')"
            @pointerdown="pressed = 'pause'"
            @pointerup="pressed === 'pause' && (pressed = null)"
            @pointercancel="clearPointer('pause')"
            @click="store.togglePause()"
        >
            <View class="icon" :style="{ backgroundImage: state.paused ? 'play-dark' : 'pause' }" />
            <Text class="label pause-text" :style="{ color: look('pause', state.paused).color }">
                {{ state.paused ? 'Play' : 'Pause' }}
            </Text>
        </View>
    </View>
</template>

<style scoped>
.panel {
    width: 100%;
    height: 100%;
    flex-direction: column;
    justify-content: space-between;
    padding: 16px;
    border-radius: 18px;
    background-color: #0a0c14b3;
    background-image: dots;
    background-size: 16px 16px;
    background-repeat: repeat;
}

/* Over the padding of the panel above and beside it too, spacing the title row and the divider as
far as the panel spaces its sections. */
.header {
    flex-direction: column;
    gap: 13px;
    margin: -16px -16px 0px;
    padding: 16px 16px 0px;
}

/* The title row and the divider let the pointer through to the header. */
.title-row {
    width: 100%;
    align-items: center;
    justify-content: space-between;
    pointer-events: none;
}

.label {
    font-family: ChangaOne;
    color: #ffffff;
    /* So that the click reaches the button under it. */
    pointer-events: none;
}

.title {
    font-size: 20px;
}

.button {
    align-items: center;
    justify-content: center;
}

.close {
    width: 28px;
    height: 28px;
    border-radius: 7px;
}

.close-text {
    font-size: 15px;
}

.divider {
    width: 100%;
    height: 1px;
    background-color: #ffffff20;
    pointer-events: none;
}

.section {
    width: 100%;
    flex-direction: column;
    gap: 6px;
}

.heading {
    font-size: 12px;
    color: #ffffff88;
}

.stepper {
    width: 100%;
    height: 44px;
    padding: 4px;
    gap: 6px;
    align-items: center;
    border-radius: 10px;
    background-color: #ffffff1f;
}

.arrow {
    width: 36px;
    height: 36px;
    flex-shrink: 0;
    border-radius: 7px;
}

.step {
    font-size: 17px;
}

.animation {
    flex-grow: 1;
    text-align: center;
}

.speed-input {
    width: 100%;
    height: 38px;
    padding: 0px 12px;
    border-radius: 9px;
    font-family: ChangaOne;
    font-size: 16px;
}

.pause {
    width: 100%;
    height: 42px;
    gap: 8px;
    border-radius: 10px;
}

.icon {
    width: 16px;
    height: 16px;
    background-size: 100% 100%;
    pointer-events: none;
}

.pause-text {
    font-size: 17px;
}
</style>
