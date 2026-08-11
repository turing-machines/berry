import { test } from "node:test"
import assert from "node:assert/strict"
import { DARK, LIGHT, themeCss, varTokens } from "../../app/src/palette.ts"

/** The two palettes: dark overrides only keys light defines, the
 * committed families never flip, and the one root stylesheet resolves
 * every token by the system appearance. */

test("every dark key exists in light — no token is born in the dark", () => {
  for (const key of Object.keys(DARK)) {
    assert.ok(key in LIGHT, `dark defines unknown token ${key}`)
  }
})

test("committed families never flip: the viewer overlay, the media tile, the scrims and the ink on accent", () => {
  const committed = Object.keys(LIGHT).filter(
    (key) => key.startsWith("overlay") || key.startsWith("media") || key.startsWith("scrim") || key === "shadow" || key === "onAccent" || key === "bundleGlow",
  )
  assert.ok(committed.length >= 12)
  for (const key of committed) {
    assert.ok(!(key in DARK), `committed token ${key} must not flip`)
  }
})

test("the web tokens are var() references and the root stylesheet resolves them under both skies", () => {
  const tokens = varTokens()
  assert.equal(tokens.accent, "var(--berry-accent)")
  assert.equal(Object.keys(tokens).length, Object.keys(LIGHT).length)
  const css = themeCss()
  assert.ok(css.startsWith(":root{"))
  assert.ok(css.includes("--berry-accent:#1d6ef2"))
  assert.ok(css.includes("@media (prefers-color-scheme: dark)"))
  assert.ok(css.includes(`--berry-accent:${DARK.accent ?? ""}`))
  // three states: a pinned sky beats the system's — dark by attribute,
  // light by exemption from the media block
  assert.ok(css.includes(`:root[data-theme="dark"]{`))
  assert.ok(css.includes(`:root:not([data-theme="light"])`))
  // the scrollbars draw from the same tokens — themed chrome, both skies
  assert.ok(css.includes("scrollbar-color:var(--berry-grip)"))
  assert.ok(css.includes("::-webkit-scrollbar-thumb"))
})
