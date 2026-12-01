import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PLACES, SECTIONS, storeKeyPlace } from '../tui/places.js'

test('every place is a section of its platform', () => {
    for (const [name, place] of Object.entries(PLACES))
        assert.ok(SECTIONS[place.platform]?.includes(place), `${name} is not in SECTIONS.${place.platform}`)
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
