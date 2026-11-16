// Shared by the tests: a stdout that records what the commands print, to read their events.
// node --test also loads this file as a test file; it has no tests.
import { Writable } from 'node:stream'

// Collects what is printed, so tests stay quiet and can check it.
export function fakeStdout() {
    const stream = new Writable({
        write(chunk, _encoding, done) {
            stream.output += chunk
            done()
        },
    })
    stream.output = ''
    return stream
}
