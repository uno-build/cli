import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PLACES, SECTIONS, storeKeyPlace } from '../tui/lib/places.js'

test('every place is a section of its platform', () => {
    for (const [name, place] of Object.entries(PLACES))
        assert.ok(SECTIONS[place.platform]?.includes(place), `${name} is not in SECTIONS.${place.platform}`)
})

test('Apple credentials share one tab for both platforms', () => {
    assert.deepEqual(Object.keys(SECTIONS), ['apple', 'android'])
    assert.deepEqual(SECTIONS.apple, [PLACES.iosProfiles, PLACES.appleCertificates, PLACES.appStoreConnectKey])
})

test('the sections of a platform have ids of their own', () => {
    for (const [platform, sections] of Object.entries(SECTIONS)) {
        const ids = sections.map((section) => section.section)
        assert.equal(new Set(ids).size, ids.length, `${platform} repeats a section id`)
    }
})

test('the key of each store has a place', () => {
    assert.equal(storeKeyPlace('ios'), PLACES.appStoreConnectKey)
    assert.equal(storeKeyPlace('android'), PLACES.serviceAccountKey)
})

test('an error of build or submit gives the place that fixes it', async () => {
    const { errorPlace } = await import('../tui/lib/places.js')
    const missing = (message) => errorPlace({ code: 'missing_credentials', message })
    assert.equal(missing('The project has no keystore to sign the release build.'), PLACES.androidKeystores)
    assert.equal(missing('uno keeps no App Store provisioning profile of this project.'), PLACES.iosProfiles)
    assert.equal(
        missing('uno keeps no Apple Distribution certificate that the provisioning profile x includes.'),
        PLACES.appleCertificates,
    )
    assert.equal(missing('Missing Mac App Store signing identities.'), PLACES.appleCertificates)
    assert.equal(errorPlace({ code: 'no_api_key', message: 'x' }), PLACES.appStoreConnectKey)
    assert.equal(errorPlace({ code: 'no_service_account_key' }), PLACES.serviceAccountKey)
    assert.equal(errorPlace({ code: 'other', message: 'keystore' }), undefined)
    assert.equal(errorPlace(undefined), undefined)
})
