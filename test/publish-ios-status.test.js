import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBuildStatus } from '../commands/publish/ios/status.mjs'

// What altool --build-status printed for an upload Apple rejected, shortened.
const FAILED = `Running altool at path '/Applications/Xcode.app/…/altool'...
=======================
=               BUILD-STATUS: FAILED
=              DELIVERY-UUID: 76420f31-6a9b-4ce8-be31-08e96e56dbef
= PROCESSING-ERRORS:
= Missing purpose string in Info.plist. It should contain a NSMicrophoneUsageDescription key. (90683)
server_warning :
code : 90683
description : Missing purpose string in Info.plist.
=              IMPORT-STATUS: FAILED
=    IS-ON-APP-STORE-CONNECT: false
= USES-NON-EXEMPT-ENCRYPTION: false
==================================
====== APP-STORE-ATTRIBUTES ======
=======================
`

describe('parseBuildStatus', () => {
    test('reads the values of the answer by their name', () => {
        assert.deepEqual(parseBuildStatus(FAILED).values, {
            buildStatus: 'FAILED',
            deliveryUuid: '76420f31-6a9b-4ce8-be31-08e96e56dbef',
            importStatus: 'FAILED',
            isOnAppStoreConnect: 'false',
            usesNonExemptEncryption: 'false',
        })
    })

    test('reads the errors of processing with their code', () => {
        assert.deepEqual(parseBuildStatus(FAILED).errors, [
            {
                code: '90683',
                message:
                    'Missing purpose string in Info.plist. It should contain a NSMicrophoneUsageDescription key.',
            },
        ])
    })

    test('has no errors while Apple processes the build', () => {
        const { values, errors } = parseBuildStatus('=               BUILD-STATUS: PROCESSING\n')
        assert.equal(values.buildStatus, 'PROCESSING')
        assert.deepEqual(errors, [])
    })
})
