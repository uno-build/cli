// What World.vue exports besides its component, from its <script>: tsc reads no .vue file, so it
// is written here too. It goes before *.vue, which also matches World.vue, so that tsc takes it.
declare module '*/World.vue' {
    import type { DefineComponent } from 'vue'
    import type { ResourcesUI } from 'uno/ui'
    import type { UIOptions, WorldUI } from './shared'
    const component: DefineComponent<Record<string, any>, Record<string, any>, any>
    export default component
    export function createWorldPlane(
        createWorldUI: NonNullable<UIOptions['createWorldUI']>,
        resources: ResourcesUI,
    ): Promise<WorldUI>
}

declare module '*.vue' {
    import type { DefineComponent } from 'vue'
    const component: DefineComponent<Record<string, any>, Record<string, any>, any>
    export default component
}
