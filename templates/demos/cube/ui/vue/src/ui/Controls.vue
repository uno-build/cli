<script setup lang="ts">
import { computed, ref } from 'vue'
import { Text, View } from 'uno/ui/vue'
import { BUTTON_LOOKS, BUTTON_SIZE } from '../shared'

const props = defineProps<{ togglePause: () => boolean }>()

const paused = ref(false)
// It lights up with the pointer over it, a mouse, or while pressed, also by a finger.
const over = ref(false)
const pressed = ref(false)
const buttonStyle = computed(() => ({
    height: BUTTON_SIZE,
    backgroundColor: BUTTON_LOOKS[pressed.value || over.value ? 'lit' : 'rest'].background,
}))

function clearPointer() {
    over.value = false
    pressed.value = false
}
</script>

<template>
    <View class="root">
        <!-- The whole width of the screen, up to 400px on desktop. -->
        <View
            class="button"
            :style="buttonStyle"
            @pointerover="over = true"
            @pointerout="clearPointer"
            @pointerdown="pressed = true"
            @pointerup="pressed = false"
            @pointercancel="clearPointer"
            @click="paused = props.togglePause()"
        >
            <Text class="label">{{ paused ? 'Resume' : 'Pause' }}</Text>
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
    /* So that drags outside the button reach the cube underneath. */
    pointer-events: none;
}

.button {
    width: 100%;
    max-width: 400px;
    align-items: center;
    justify-content: center;
    border-radius: 12px;
}

.label {
    font-family: ChangaOne;
    font-size: 22px;
    color: #ffffff;
    /* So that the click reaches the button. */
    pointer-events: none;
}
</style>
