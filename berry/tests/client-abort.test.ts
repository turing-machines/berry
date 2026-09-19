import assert from "node:assert/strict"
import { createRequire } from "node:module"
import test from "node:test"
import { throwIfAborted } from "../clients/app/src/abort.ts"
import { fileBytes, PreviewError } from "../clients/app/src/file-preview.ts"

// The phone's signal, not Node's: the polyfill React Native installs as the global (Libraries/Core/setUpXHR.js). Node's
// own AbortSignal has throwIfAborted and a reason, which is how the viewer's read passed here and failed on the phone.
const { AbortController: PhoneAbortController } = createRequire(new URL("../clients/app/package.json", import.meta.url))("abort-controller/dist/abort-controller") as { AbortController: typeof AbortController }

test("the phone's signal has neither throwIfAborted nor a reason", () => {
  const controller = new PhoneAbortController()
  assert.equal((controller.signal as { throwIfAborted?: unknown }).throwIfAborted, undefined)
  controller.abort(new Error("dropped"))
  assert.equal(controller.signal.aborted, true)
  assert.equal((controller.signal as { reason?: unknown }).reason, undefined)
})

test("throwIfAborted passes a live signal and throws an aborted one's reason, or an AbortError where it has none", () => {
  const phone = new PhoneAbortController()
  throwIfAborted(phone.signal)
  phone.abort()
  assert.throws(() => throwIfAborted(phone.signal), (error: unknown) => error instanceof DOMException && error.name === "AbortError")
  const reason = new Error("the person closed the viewer")
  const native = new AbortController()
  throwIfAborted(native.signal)
  native.abort(reason)
  assert.throws(() => throwIfAborted(native.signal), (error: unknown) => error === reason)
})

test("a file preview reads to its end under the phone's signal, and its own failures are sentences for the person", async () => {
  const request = (async () => new Response(new Uint8Array(12).fill(65))) as typeof fetch
  const read = await fileBytes(request, "https://fixture/file", new PhoneAbortController().signal, 64)
  assert.equal(read.bytes.length, 12)
  assert.equal(read.truncated, false)
  const closed = new PhoneAbortController()
  closed.abort()
  await assert.rejects(fileBytes(request, "https://fixture/file", closed.signal, 64), (error: unknown) => error instanceof DOMException && error.name === "AbortError" && !(error instanceof PreviewError))
  await assert.rejects(fileBytes((async () => new Response("denied", { status: 401 })) as typeof fetch, "https://fixture/file", new PhoneAbortController().signal, 64), (error: unknown) => error instanceof PreviewError && /HTTP 401/.test(error.message))
  await assert.rejects(fileBytes(request, "https://fixture/file", new PhoneAbortController().signal, 8), (error: unknown) => error instanceof PreviewError && /preview limit/.test(error.message))
})
