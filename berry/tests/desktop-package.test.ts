import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"

/** Every module the desktop's main process requires from its own directory ships in the package: a file the
 * builder's list leaves out is a "Berry could not start" at the person's first launch (desktop 2026-09-18, the
 * floating bar's module). */
test("every desktop main-process module required next to main.cjs is listed for packaging", () => {
  const root = new URL("../clients/desktop/", import.meta.url).pathname
  const listed = new Set([...readFileSync(`${root}electron-builder.yml`, "utf8").matchAll(/^\s+- ([a-z-]+\.cjs)$/gm)].map(match => match[1]))
  const required = [...readFileSync(`${root}main.cjs`, "utf8").matchAll(/require\("\.\/([a-z-]+\.cjs)"\)/g)].map(match => match[1])
  assert.ok(required.length >= 5, "main.cjs requires its own modules")
  for (const name of required) assert.ok(listed.has(name), `${name} is required by main.cjs and must be listed in electron-builder.yml`)
})

test("the browser guests browse under the shell's own name: no user agent is set on their partition, and the probe that asks the gate stays", () => {
  const root = new URL("../clients/desktop/", import.meta.url).pathname
  const main = readFileSync(`${root}main.cjs`, "utf8")
  assert.ok(!/setUserAgent\(/.test(main), "a guest claiming Chrome without Chrome's client hints is refused by sign-in gates (Google, 2026-09-18); ask the gate with `npm run probe:identity` before changing the identity")
  assert.match(readFileSync(`${root}identity-probe.cjs`, "utf8"), /accounts\.google\.com/, "the probe takes Google's identifier step")
  assert.match(readFileSync(`${root}package.json`, "utf8"), /"probe:identity": "electron identity-probe\.cjs"/)
})
