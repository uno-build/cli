import { type ResourcesUI, UI } from 'uno/ui'
import { BUTTON_LOOKS, BUTTON_SIZE, MODELS, type Model } from '../shared'

export type Screen = Awaited<ReturnType<typeof createScreen>>

// What the controls show of the state that index.ts keeps, and what they do to change it.
export type ScreenOptions = {
    state: () => { shown: Model; selected: boolean; loading: Model | undefined }
    selectModel: (model: Model) => void
}

// The controls in 2D screen space, laid out with Yoga: a Fox / Michelle model toggle at the bottom.
export async function createScreen(resources: ResourcesUI, { state, selectModel }: ScreenOptions) {
    const { ui } = await UI.create({ resources })
    const refreshers: Array<() => void> = []

    const root = ui.root!
    root.style('flexDirection', 'column')
    root.style('justifyContent', 'flex-end')
    root.style('alignItems', 'center')
    root.style('padding', '32px')

    // Segmented Fox / Michelle toggle with icons, up to 400px on desktop.
    const modelToggle = ui.create()!
    modelToggle.style('width', '100%')
    modelToggle.style('maxWidth', '400px')
    modelToggle.style('height', BUTTON_SIZE)
    modelToggle.style('padding', '4px')
    modelToggle.style('gap', '4px')
    modelToggle.style('borderRadius', '12px')
    modelToggle.style('backgroundColor', '#00000066')
    modelToggle.style('border', '1px solid #FFFFFF22')
    root.add(modelToggle)

    const toggleRestHidden = {
        background: '#00000000',
        border: '2px solid #00000000',
        color: '#FFFFFF88',
    }
    const toggleRestShown = {
        background: '#000000',
        border: '2px solid #00000000',
        color: '#FFFFFF',
    }
    for (const model of Object.keys(MODELS) as Model[]) {
        const icon = ui.create()!
        icon.style('width', '20px')
        icon.style('height', '20px')
        icon.style('backgroundSize', '100% 100%')
        icon.style('pointerEvents', 'none')

        const label = ui.create()!
        label.style('fontFamily', 'ChangaOne')
        label.style('fontSize', '18px')
        label.style('pointerEvents', 'none')

        const node = ui.create()!
        node.style('height', '100%')
        node.style('alignItems', 'center')
        node.style('justifyContent', 'center')
        node.style('borderRadius', '8px')
        node.style('flexGrow', '1')
        node.style('flexBasis', '0px')
        node.style('gap', '8px')
        modelToggle.add(node)
        node.add(icon)
        node.add(label)

        let over = false
        let pressed = false
        const refresh = () => {
            const { shown, selected, loading } = state()
            const isShown = shown === model
            const isSelected = isShown && selected
            const isLoading = loading === model
            const look = isSelected
                ? BUTTON_LOOKS.active
                : pressed || over
                  ? BUTTON_LOOKS.lit
                  : isShown
                    ? toggleRestShown
                    : toggleRestHidden
            node.style('backgroundColor', look.background)
            node.style('border', look.border)
            icon.style('display', isLoading ? 'none' : 'flex')
            icon.style('backgroundImage', isSelected ? `${model}-dark` : model)
            label.style('color', look.color)
            label.text(isLoading ? 'Loading...' : MODELS[model].name)
        }
        const updateLook = () => {
            refresh()
            ui.update()
        }
        refresh()
        node.on('pointerover', () => ((over = true), updateLook()))
        node.on('pointerout', () => ((over = pressed = false), updateLook()))
        node.on('pointerdown', () => ((pressed = true), updateLook()))
        node.on('pointerup', () => ((pressed = false), updateLook()))
        node.on('pointercancel', () => ((over = pressed = false), updateLook()))
        node.on('click', () => selectModel(model))
        refreshers.push(refresh)
    }

    return {
        ui,
        // Shows the state again, after index.ts changes it.
        refresh() {
            for (const refresh of refreshers) refresh()
            ui.update()
        },
    }
}
