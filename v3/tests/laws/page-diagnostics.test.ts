import assert from "node:assert/strict"
import test from "node:test"
import vm from "node:vm"
import { contentPolicy, withDiagnostics } from "../../server/page-diagnostics.ts"

/**
 * THE CLASS: a page fails where only a person with DevTools open can see.
 * A live tape shipped a 3D game, got "black screen" back, and spent ten
 * passes guessing — importing the library as a blob, rewriting its exports
 * with a regular expression, inlining 670 KB into the document — while the
 * browser had known the answer from the first second and told nobody.
 */

test("a page keeps its own shape: the prelude never changes how it parses", () => {
  const page = '<!doctype html>\n<html><head><meta charset="utf-8"></head><body>hi</body></html>'
  const served = withDiagnostics(page)
  // A script standing before the doctype puts the browser in quirks mode,
  // and a diagnostic that changes the layout it diagnoses is worse than none.
  assert.match(served, /^<!doctype html>/i)
  assert.ok(served.indexOf("<script>") > served.indexOf("<head>"), "it stands inside the head, after it opens")
  assert.ok(served.includes("<body>hi</body>"), "the author's document is untouched")
})

test("a fragment with no head or html still gets eyes", () => {
  const served = withDiagnostics("<div>just a fragment</div>")
  assert.ok(served.includes("just a fragment"))
  assert.ok(served.includes("securitypolicyviolation"))
  // After the doctype when there is one, even with no html element.
  const doctyped = withDiagnostics("<!doctype html>\n<div>x</div>")
  assert.match(doctyped, /^<!doctype html>/i)
})

test("every way a page can fail has a way back", () => {
  const prelude = withDiagnostics("<html><head></head></html>")
  // A failed subresource reaches no onerror handler: it is an error EVENT
  // on the element, in the capture phase only. This is the one that names
  // a blocked library by its URL.
  assert.ok(prelude.includes("addEventListener('error'") && prelude.includes("},true);"))
  assert.ok(prelude.includes("unhandledrejection"))
  // A policy refusal is invisible everywhere else: no error, no status,
  // just a resource that never arrives.
  assert.ok(prelude.includes("securitypolicyviolation"))
  assert.ok(prelude.includes("page_resource_failed"))
  // Bounded: a page faulting every frame must not own the next window.
  assert.match(prelude, /left--<=0/)
})

test("a muted husk is never relayed as the fault: the prelude names what the browser hid", () => {
  // The class, from a live tape: the browser mutes errors it deems foreign
  // — and in an opaque-origin sandbox that covers ES modules — so the model
  // read "Uncaught , line 0", confabulated a cause, and rewrote the wrong
  // thing while the real error waited underneath. The prelude runs here
  // exactly as the page runs it, against the husk the tape delivered.
  const handlers: { [name: string]: ((event: unknown) => void)[] } = {}
  const posted: { fault: { code: string; detail: { [k: string]: unknown } } }[] = []
  const listen = (name: string, handler: (event: unknown) => void): void => {
    ;(handlers[name] ??= []).push(handler)
  }
  const script = /<script>([\s\S]*?)<\/script>/.exec(withDiagnostics("<html><head></head></html>"))![1]!
  const context = {
    window: { addEventListener: listen },
    document: { addEventListener: listen },
    parent: { postMessage: (message: (typeof posted)[number]) => posted.push(message) },
  }
  vm.runInNewContext(script, context)

  handlers["error"]![0]!({ message: "Uncaught ", filename: "http://door/blobs/sha256:b", lineno: 0 })
  handlers["error"]![0]!({ message: "Script error.", filename: "", lineno: 0 })
  handlers["error"]![0]!({
    message: "Uncaught SecurityError: localStorage denied",
    filename: "http://door/blobs/sha256:b",
    lineno: 236,
  })

  assert.equal(posted.length, 3)
  for (const husk of posted.slice(0, 2)) {
    assert.equal(husk.fault.code, "page_error")
    assert.equal(husk.fault.detail["muted"], true, "the hiding itself is the stated fact")
    // The fault teaches the mend at the point of failure: where the text
    // is, and the two gestures that unhide it.
    assert.match(String(husk.fault.detail["message"]), /muted/)
    assert.match(String(husk.fault.detail["message"]), /devtools/)
    assert.match(String(husk.fault.detail["message"]), /type=module|try\/catch/)
  }
  // A real message passes through whole — the husk branch takes nothing else.
  // (JSON round-trip: the detail was minted in the vm realm, whose Object
  // prototype is not this realm's.)
  assert.deepEqual(JSON.parse(JSON.stringify(posted[2]!.fault.detail)), {
    message: "Uncaught SecurityError: localStorage denied",
    source: "http://door/blobs/sha256:b",
    line: 236,
  })
})

test("the policy names the origin explicitly, because a sandboxed page has no self", () => {
  const policy = contentPolicy("http://127.0.0.1:4626")
  // Screens are hosted in a sandboxed frame with no allow-same-origin, so
  // the document's origin is OPAQUE — and against an opaque origin 'self'
  // matches NOTHING. Written with it, the policy blocked a package's own
  // sibling files: only inline script ever ran, and the model kept
  // concluding that one giant self-contained file was the only shape that
  // worked.
  assert.ok(!policy.includes("'self'"), "not one directive may lean on it")
  for (const directive of ["default-src", "script-src", "style-src", "img-src", "font-src", "media-src", "connect-src"]) {
    assert.ok(policy.includes(`${directive} http://127.0.0.1:4626`), `${directive} names the door`)
  }
})

test("an application may reach the network, and may not act on anyone's behalf", () => {
  const policy = contentPolicy("http://127.0.0.1:4626")
  // Closed on the reasoning that a screen needs nothing out there because
  // its files are in the graph — true for a card, false for an application.
  for (const directive of ["script-src", "style-src", "img-src", "font-src", "media-src", "connect-src"]) {
    const line = policy.split("; ").find((one) => one.startsWith(directive))!
    assert.ok(line.includes("https:"), `${directive} lets a real application load what it needs`)
  }
  assert.ok(policy.includes("form-action 'none'"), "a page still has no business collecting anything for anyone")
})
