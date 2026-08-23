import { test } from "node:test"
import assert from "node:assert/strict"
import { parseCatalog } from "../model/catalog.ts"
import { CHARS_PER_TOKEN, LIMITS, limitsOf } from "../processor/limits.ts"

/** The catalog and the window it sets: a model's `context` (tokens) keeps
 * the compile's W below the model's own window; a model without one runs
 * under the policy's W; no model raises W above the policy's. */

test("the catalog reads a model's context window, and limitsOf sets W below it — never above the policy's", () => {
  const catalog = parseCatalog(`
providers:
  p:
    protocol: openai
    auth_env: KEY
models:
  small:
    provider: p
    wire: small-1
    context: 8192
  wide:
    provider: p
    wire: wide-1
    context: 1000000
  unknown:
    provider: p
    wire: unknown-1
`)
  assert.equal(catalog.models.get("small")?.context, 8192)
  assert.equal(catalog.models.get("unknown")?.context, undefined)
  assert.deepEqual(limitsOf(catalog.models.get("small")?.context), { ...LIMITS, contextWindow: Math.floor(8192 * CHARS_PER_TOKEN) })
  assert.deepEqual(limitsOf(catalog.models.get("wide")?.context), LIMITS) // the policy's W is the ceiling
  assert.deepEqual(limitsOf(undefined), LIMITS)
  assert.throws(() => parseCatalog(`providers:\n  p:\n    protocol: openai\n    auth_env: KEY\nmodels:\n  bad:\n    provider: p\n    wire: x\n    context: many\n`), /finite number/)
})

test("an entry pins its upstream hosts — parsed in order; refused empty, and refused under a protocol that is its own host", () => {
  const catalog = parseCatalog(`
providers:
  router:
    protocol: openrouter
    auth_env: KEY
models:
  pinned:
    provider: router
    wire: vendor/model
    upstream: [Vendor, Other]
  free:
    provider: router
    wire: vendor/model
`)
  assert.deepEqual(catalog.models.get("pinned")?.upstream, ["Vendor", "Other"])
  assert.equal(catalog.models.get("free")?.upstream, undefined)
  assert.throws(() => parseCatalog(`providers:\n  router:\n    protocol: openrouter\n    auth_env: KEY\nmodels:\n  bad:\n    provider: router\n    wire: v\n    upstream: []\n`), /non-empty list of upstream host names/)
  assert.throws(() => parseCatalog(`providers:\n  direct:\n    protocol: openai\n    auth_env: KEY\nmodels:\n  bad:\n    provider: direct\n    wire: v\n    upstream: [Vendor]\n`), /is its own host/)
})
