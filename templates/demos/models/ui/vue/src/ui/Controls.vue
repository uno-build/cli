<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { Image, Text, View } from 'uno/ui/vue'
import { BUTTON_LOOKS, BUTTON_SIZE, events, MODELS, type Model } from '../shared'

type ButtonId = 'pause' | 'load'

const paused = ref(false)
// The game starts with the fox, and the button loads the other model.
const shown = ref<Model>('fox')
// Until the world emits WORLD_SHOWN or WORLD_SHOW_FAILED, the button does nothing.
const loading = ref(false)
const other = computed<Model>(() => (shown.value === 'fox' ? 'michelle' : 'fox'))

// Each button lights up with the pointer over it, a mouse, or while pressed, also by a finger.
const over = ref<ButtonId | null>(null)
const pressed = ref<ButtonId | null>(null)

const offShown = events.on('WORLD_SHOWN', ({ model }) => {
    shown.value = model
    loading.value = false
})
const offFailed = events.on('WORLD_SHOW_FAILED', ({ model, error }) => {
    console.error(`Could not load the ${model}:`, error)
    loading.value = false
})
onUnmounted(() => {
    offShown()
    offFailed()
})

function buttonStyle(id: ButtonId) {
    const look = BUTTON_LOOKS[pressed.value === id || over.value === id ? 'lit' : 'rest']
    return {
        ...(id === 'pause' ? { width: BUTTON_SIZE } : {}),
        height: BUTTON_SIZE,
        backgroundColor: look.background,
        border: look.border,
    }
}

function clearPointer(id: ButtonId) {
    if (over.value === id) over.value = null
    if (pressed.value === id) pressed.value = null
}

function togglePause() {
    paused.value = !paused.value
    events.emit(paused.value ? 'UI_PAUSE' : 'UI_PLAY')
}

function loadOther() {
    if (loading.value) return
    loading.value = true
    events.emit('UI_SHOW', { model: other.value })
}
</script>

<template>
    <View class="root">
        <!-- The whole width of the screen, up to 400px on desktop. -->
        <View class="row">
            <View
                class="button pause"
                :style="buttonStyle('pause')"
                @pointerover="over = 'pause'"
                @pointerout="clearPointer('pause')"
                @pointerdown="pressed = 'pause'"
                @pointerup="pressed === 'pause' && (pressed = null)"
                @pointercancel="clearPointer('pause')"
                @click="togglePause"
            >
                <Image :src="paused ? 'play' : 'pause'" width="28px" height="28px" class="icon" />
            </View>
            <View
                class="button load"
                :style="buttonStyle('load')"
                @pointerover="over = 'load'"
                @pointerout="clearPointer('load')"
                @pointerdown="pressed = 'load'"
                @pointerup="pressed === 'load' && (pressed = null)"
                @pointercancel="clearPointer('load')"
                @click="loadOther"
            >
                <Text class="label">
                    {{ loading ? 'Loading...' : `Load ${MODELS[other].name}` }}
                </Text>
            </View>
        </View>
    </View>
</template>

<style scoped>
.root {
    width: 100%;
    height: 100%;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    padding: 32px;
    /* So that clicks outside the buttons reach the scene and HUD underneath. */
    pointer-events: none;
}

.row {
    width: 100%;
    max-width: 400px;
    gap: 12px;
    pointer-events: none;
}

.button {
    align-items: center;
    justify-content: center;
    border-radius: 12px;
}

.pause {
    flex-shrink: 0;
}

.load {
    flex-grow: 1;
}

.icon {
    object-fit: fill;
    /* So that the click reaches the button. */
    pointer-events: none;
}

.label {
    font-family: ChangaOne;
    font-size: 22px;
    color: #ffffff;
    pointer-events: none;
}
</style>
