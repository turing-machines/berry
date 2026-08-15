import { test } from "node:test"
import assert from "node:assert/strict"
import { DARK, HOST_TOKENS, hostTokens, LIGHT, themeCss, varTokens } from "../../clients/packages/ui/palette.ts"

/** The two palettes: dark overrides only keys light defines, the
 * committed families never flip, and the one root stylesheet resolves
 * every token by the system appearance. */

test("every dark key exists in light — no token is born in the dark", () => {
  for (const key of Object.keys(DARK)) {
    assert.ok(key in LIGHT, `dark defines unknown token ${key}`)
  }
})

test("committed families never flip: the viewer overlay, the media tile and the scrims — and the accent ink FOLLOWS its sky", () => {
  const committed = Object.keys(LIGHT).filter(
    (key) => key.startsWith("overlay") || key.startsWith("media") || key.startsWith("scrim") || key === "shadow" || key === "bundleGlow",
  )
  assert.ok(committed.length >= 12)
  for (const key of committed) {
    assert.ok(!(key in DARK), `committed token ${key} must not flip`)
  }
  // the dark accent is near-white (monochrome family), so the ink on
  // it MUST flip dark — white on white would vanish
  assert.ok(typeof DARK.onAccent === "string" && DARK.onAccent !== LIGHT.onAccent)
  assert.ok(typeof DARK.accentGroundInk === "string") // the user bubble's own ink follows too
})

test("§12.2 the host tokens resolve under both skies — lowercase-kebab names the prelude's gate admits, every one drawn from the palette", () => {
  for (const [name, key] of Object.entries(HOST_TOKENS)) {
    assert.match(name, /^[a-z][a-z-]*$/, `host token ${name} would die at the prelude's gate`)
    assert.ok(key in LIGHT, `host token ${name} points at unknown palette key ${String(key)}`)
  }
  const light = hostTokens("light")
  const dark = hostTokens("dark")
  assert.deepEqual(Object.keys(light), Object.keys(HOST_TOKENS))
  assert.deepEqual(Object.keys(dark), Object.keys(HOST_TOKENS))
  for (const name of Object.keys(HOST_TOKENS)) {
    assert.ok(typeof light[name] === "string" && light[name] !== "", `host token ${name} unresolved under the light sky`)
    assert.ok(typeof dark[name] === "string" && dark[name] !== "", `host token ${name} unresolved under the dark sky`)
  }
  // literals, never var() references — a frame is its own document and
  // the glass's root stylesheet cannot reach across it
  assert.equal(light["background"], LIGHT.surface)
  assert.equal(dark["background"], DARK.surface)
  // the accent ink follows its sky through the hand-off: the dark
  // accent is near-white and carries its own dark ink
  assert.equal(dark["on-accent"], DARK.onAccent)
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
