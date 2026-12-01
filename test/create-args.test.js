import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { ARGS } from '../commands/create/args.mjs'

// The app id is the bundle id of iOS and the applicationId of Android, which allows no hyphens.
describe('create app-id', () => {
    const valid = (id) => ARGS['app-id'].validate.test(id)

    test('takes reverse domain ids', () => {
        assert.ok(valid('com.mycompany.mygame'))
        assert.ok(valid('com.acme2.game3d'))
    })

    test('rejects hyphens, which Android does not allow', () => {
        assert.equal(valid('com.my-company.game'), false)
        assert.equal(valid('com.acme.my-game'), false)
    })

    test('rejects uppercase, a single segment and segments that do not start with a letter', () => {
        assert.equal(valid('com.Acme.game'), false)
        assert.equal(valid('mygame'), false)
        assert.equal(valid('com.acme.3dgame'), false)
        assert.equal(valid('com..game'), false)
    })

    test('the default is the provisional one of the title, without its hyphens, and is not asked', () => {
        assert.equal(ARGS['app-id'].default({ title: 'Space Race' }), 'uno.build.spacerace')
        assert.equal(ARGS['app-id'].default({ title: '2048' }), 'uno.build.app2048')
        assert.ok(valid(ARGS['app-id'].default({ title: '2048' })))
        assert.equal(ARGS['app-id'].ask, false)
    })
})
