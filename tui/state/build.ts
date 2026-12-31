import { createBuildWorkflow } from '../lib/build.js'
import type { Navigation } from './navigation.ts'
import type { Project } from './project.ts'
import { createQuestions } from './questions.ts'
import { platforms } from './run.ts'

export function createBuildDialog(project: Project, nav: Navigation, started: () => void) {
    const questions = createQuestions(project, nav)
    return {
        get active() {
            return questions.active
        },
        draw: questions.draw,
        close: questions.close,
        open() {
            const { builder, dir, execute } = project
            if (!builder || !dir || !execute || builder.active.length || questions.active) return
            const workflow = createBuildWorkflow(dir, (args: string[], env?: Record<string, string>) =>
                execute(args, args.includes('list') ? questions.lifetime : questions.signal, env),
            )
            let checkedApple = false
            questions.open({
                id: 'build-dialog',
                title: 'Build',
                note: 'uno build',
                args: {
                    ...workflow.args,
                    platform: { ...workflow.args.platform, options: platforms, default: 'web' },
                },
                answered(name, value) {
                    if (name === 'platform' && value === 'ios') workflow.askApple()
                },
                back(name) {
                    if (name === 'platform') checkedApple = false
                },
                prepare(name, values) {
                    if (checkedApple || name !== 'signing' || values.platform === 'android') return
                    const mac = values.platform === 'macos'
                    if (mac) workflow.askApple('macos')
                    const signing = workflow.prepare.signing
                    const signal = questions.signal
                    return {
                        text: mac ? 'Checking macOS certificates' : signing.text,
                        async run() {
                            await signing.run()
                            if (!signal.aborted) checkedApple = true
                        },
                    }
                },
                submit(answers) {
                    if (builder.active.length) return
                    builder.start(workflow.buildTarget(answers))
                    started()
                },
            })
        },
    }
}
