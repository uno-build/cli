import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slug } from '../lib/text.js'

test('slug lowercases and joins words with hyphens', () => {
    assert.equal(slug('My Game'), 'my-game')
})

test('slug removes accents', () => {
    assert.equal(slug('Café Ñandú'), 'cafe-nandu')
})

test('slug collapses symbols and trims hyphens at the ends', () => {
    assert.equal(slug('  --My   Game!! & Co--  '), 'my-game-co')
})

test('slug keeps digits', () => {
    assert.equal(slug('3D Game 2'), '3d-game-2')
})

test('slug of a text without letters or digits is empty', () => {
    assert.equal(slug('!!! ???'), '')
})
