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
