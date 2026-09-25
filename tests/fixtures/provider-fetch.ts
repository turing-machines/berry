// Exercise the real CLI and vendor SDKs against the test's local HTTP server.
const endpoint = process.env.BERRY_TEST_ENDPOINT
if (!endpoint) throw new Error('Missing local provider endpoint')
const send = globalThis.fetch
globalThis.fetch = (url, init) => send(new URL(new URL(url instanceof Request ? url.url : String(url)).pathname, endpoint), init)
