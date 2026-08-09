import { test } from "node:test"
import { runInNewContext } from "node:vm"
import assert from "node:assert/strict"
import { allowsNavigation, bridgeScript, spokenByScreen } from "../../app/src/screen-frame.ts"
import { readPageEvent } from "../../app/src/page-event.ts"

/**
 * A live screen is the same screen on every host. On web the browser's
 * sandbox enforces what it may do; off web there is no such attribute, so
 * the same isolation is assembled by hand — and assembled HERE, in one
 * pure place, so the two hosts differ only in the frame they hang it on.
 */
test("a screen may reach the bytes this machine served it, and nowhere else", () => {
  const server = "http://127.0.0.1:4626"
  assert.equal(allowsNavigation(server, `${server}/blobs/sha256:abc`), true)
  assert.equal(allowsNavigation(server, `${server}/ui/sha256:abc/index.html`), true)
  // Relative addressing is the whole point of a package: it resolves
  // against the origin it was served from, so it is that origin.
  assert.equal(allowsNavigation(server, "./app.js"), true)
  assert.equal(allowsNavigation(server, "/blobs/sha256:abc"), true)
  // A page that follows a link, a redirect or a form post to the open
  // internet is trying to be a browser.
  assert.equal(allowsNavigation(server, "https://example.com/"), false)
  assert.equal(allowsNavigation(server, "http://127.0.0.1:9999/"), false)
  assert.equal(allowsNavigation(server, "file:///etc/passwd"), false)
  assert.equal(allowsNavigation(server, "javascript:alert(1)"), false)
  // The blank document a frame starts on is not navigation.
  assert.equal(allowsNavigation(server, "about:blank"), true)
})

test("a page speaks the SAME gesture on every host, and one reader hears it", () => {
  // The class this prevents before it exists: a second event vocabulary
  // for native. The seed teaches `parent.postMessage({event}, "*")`; off
  // web there is no parent window, so the bridge IS the parent — the page
  // is written once and runs on both hosts byte for byte.
  const script = bridgeScript()
  assert.match(script, /window\.ReactNativeWebView/)
  assert.match(script, /'parent'/)
  // What the page may DO is not here: it rides with the bytes as the
  // door's own content policy (tests/laws/byte-door.test.ts), so no host
  // is trusted to apply it.
  assert.doesNotMatch(script, /Content-Security-Policy/)

  // The bridge RUNS, and what it hands the host is what the shared reader
  // reads: a witness on the text alone would pass while the shim quietly
  // dropped every act.
  const sent: string[] = []
  const attached: { [key: string]: string }[] = []
  const window: { [key: string]: unknown } = {
    ReactNativeWebView: { postMessage: (data: string) => sent.push(data) },
  }
  const document = {
    createElement: () => {
      const node: { [key: string]: string } = {}
      const element = {
        setAttribute: (key: string, value: string) => {
          node[key] = value
        },
        node,
      }
      return element
    },
    head: {
      appendChild: (element: { node: { [key: string]: string } }) => attached.push(element.node),
    },
  }
  runInNewContext(script, { window, document })
  const parent = window["parent"] as { postMessage: (data: unknown, target?: string) => void }
  // The page writes exactly what the seed teaches, target and all.
  parent.postMessage({ event: "greeted", who: "Ada" }, "*")
  assert.equal(sent.length, 1, "the act reached the host")
  assert.deepEqual(readPageEvent(spokenByScreen(sent[0]!)), { name: "greeted", who: "Ada" })
  assert.equal(attached.length, 0, "the bridge adds nothing to the page: it only gives it a parent")

  // The round trip: what a page posts, wrapped by the bridge as a string,
  // read back by the reader BOTH lanes share.
  const posted = { event: "greeted", who: "Ada", at: 7 }
  assert.deepEqual(readPageEvent(spokenByScreen(JSON.stringify(posted))), { name: "greeted", who: "Ada", at: 7 })
  // The act's NAME wins over a payload field of the same spelling: a page
  // reporting a person's name must not rename the act to "Ada".
  assert.deepEqual(readPageEvent(spokenByScreen(JSON.stringify({ event: "greeted", name: "Ada" }))), {
    name: "greeted",
  })
})

test("a page that speaks nonsense is absence, never a half-act", () => {
  assert.equal(spokenByScreen("not json at all"), undefined)
  assert.equal(readPageEvent(spokenByScreen("not json at all")), undefined)
  // A message with no event is not an act on either host.
  assert.equal(readPageEvent(spokenByScreen(JSON.stringify({ hello: "world" }))), undefined)
})
