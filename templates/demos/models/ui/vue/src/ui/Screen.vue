<script setup lang="ts">
import { ref } from 'vue'
import { Text, View } from 'uno/ui/vue'
import { BUTTON_LOOKS, BUTTON_SIZE, MODELS, type Model } from '../shared'
import type { Store } from './index'

// The controls in 2D screen space, laid out with Yoga: a Fox / Michelle model toggle at the bottom.
const { store } = defineProps<{ store: Store }>()
const models = Object.keys(MODELS) as Model[]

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

// Each model lights up with the pointer over it, a mouse, or while pressed, also by a finger.
const over = ref<Model | null>(null)
const pressed = ref<Model | null>(null)

const isSelected = (model: Model) => store.state.shown === model && store.state.selected
const isLoading = (model: Model) => store.state.loading === model

function look(model: Model) {
    if (isSelected(model)) return BUTTON_LOOKS.active
    if (pressed.value === model || over.value === model) return BUTTON_LOOKS.lit
    return store.state.shown === model ? TOGGLE_REST_SHOWN : TOGGLE_REST_HIDDEN
}

function clearPointer(model: Model) {
    if (over.value === model) over.value = null
    if (pressed.value === model) pressed.value = null
}
</script>

<template>
    <View class="root">
        <!-- Segmented Fox / Michelle toggle with icons, up to 400px on desktop. -->
        <View class="toggle" :style="{ height: BUTTON_SIZE }">
            <View
                v-for="model in models"
                :key="model"
                class="model"
                :style="{ backgroundColor: look(model).background, border: look(model).border }"
                @pointerover="over = model"
                @pointerout="clearPointer(model)"
                @pointerdown="pressed = model"
                @pointerup="pressed === model && (pressed = null)"
                @pointercancel="clearPointer(model)"
                @click="store.selectModel(model)"
            >
                <View
                    class="icon"
                    :style="{
                        display: isLoading(model) ? 'none' : 'flex',
                        backgroundImage: isSelected(model) ? `${model}-dark` : model,
                    }"
                />
                <Text class="label" :style="{ color: look(model).color }">
                    {{ isLoading(model) ? 'Loading...' : MODELS[model].name }}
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
    /* So that clicks outside the toggle reach the scene and HUD underneath. */
    pointer-events: none;
}

.toggle {
    width: 100%;
    max-width: 400px;
    padding: 4px;
    gap: 4px;
    border-radius: 12px;
    background-color: #00000066;
    border: 1px solid #ffffff22;
}

.model {
    height: 100%;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    flex-grow: 1;
    flex-basis: 0px;
    gap: 8px;
}

.icon {
    width: 20px;
    height: 20px;
    background-size: 100% 100%;
    pointer-events: none;
}

.label {
    font-family: ChangaOne;
    font-size: 18px;
    pointer-events: none;
}
</style>
