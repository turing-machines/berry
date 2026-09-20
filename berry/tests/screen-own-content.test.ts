import assert from "node:assert/strict"
import test from "node:test"
import { ownContent } from "../clients/app/src/screen-link.ts"

test("a screen's pane admits its own content by its address, plain or under a capability, and nothing else", () => {
  const server = "http://127.0.0.1:8788", address = "a".repeat(64), other = "b".repeat(64)
  assert.equal(ownContent(`${server}/site/${address}/`, server, address), true)
  assert.equal(ownContent(`${server}/site/${address}/styles.css`, server, address), true)
  assert.equal(ownContent(`${server}/site/3f2a.1790000000.bWFj~${address}/index.html`, server, address), true)
  assert.equal(ownContent(`${server}/screen/frame?address=sha256:${address}`, server, address), true)
  assert.equal(ownContent(`${server}/screen/data?address=${address}`, server, address), true)
  assert.equal(ownContent(`${server}/site/${other}/`, server, address), false, "another screen's site")
  assert.equal(ownContent(`${server}/site/cap~${other}/`, server, address), false)
  assert.equal(ownContent(`${server}/account`, server, address), false)
  assert.equal(ownContent(`https://example.org/site/${address}/`, server, address), false, "another origin")
  assert.equal(ownContent("not a url", server, address), false)
})
