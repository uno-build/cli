import { once } from 'node:events'
import path from 'node:path'
import { fail } from '../../../lib/output.js'

export async function createDmg(app, title) {
    const { default: appDmg } = await import('@jmole/appdmg').catch(() =>
        fail('The macOS disk image builder is missing. Reinstall Uno with optional dependencies enabled.', {
            code: 'missing_dependency',
        }),
    )
    const target = app.slice(0, -4) + '.dmg'
    const image = appDmg({
        target,
        basepath: import.meta.dirname,
        specification: {
            title,
            icon: path.join(app, 'Contents/Resources/AppIcon.icns'),
            background: 'install.png',
            'icon-size': 112,
            contents: [
                { type: 'file', path: app, name: title + '.app', x: 150, y: 145 },
                { type: 'link', path: '/Applications', x: 490, y: 145 },
            ],
        },
    })
    await once(image, 'finish')
    return target
}
