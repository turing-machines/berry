import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { execFileSync } from "node:child_process"
import { BuildInputs } from "../scripts/build-inputs.ts"

test("an iOS runner change does not invalidate the Android artifact", t => {
  const repository = mkdtempSync(join(tmpdir(), "berry-mobile-recipe-"))
  t.after(() => rmSync(repository, { recursive: true, force: true }))
  const root = join(repository, "berry")
  mkdirSync(join(root, "clients/app"), { recursive: true })
  mkdirSync(join(repository, ".github/workflows"), { recursive: true })
  writeFileSync(join(root, "clients/app/index.ts"), "shared application")
  const workflow = join(repository, ".github/workflows/mobile.yml")
  const put = (ios: string) => writeFileSync(workflow, `jobs:\n  android:\n    runs-on: ubuntu-latest\n  ios:\n    runs-on: ${ios}\n`)
  put("macos-15")
  execFileSync("git", ["init", "-q"], { cwd: repository })
  execFileSync("git", ["add", "."], { cwd: repository })
  const before = new BuildInputs(root).mobile()
  put("macos-26")
  const after = new BuildInputs(root).mobile()
  assert.equal(after.android, before.android)
  assert.notEqual(after.ios, before.ios)
})

test("build identities follow subsystem dependencies and platform payloads, excluding documentation", t => {
  const root = mkdtempSync(join(tmpdir(), "berry-build-inputs-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync("git", ["init", "-q"], { cwd: root })
  const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
  for (const file of ["scripts/build-inputs.ts", "package-lock.json", "memory/memory.ts", "clients/app/index.ts", "clients/app/App.native.tsx", "clients/desktop/main.cjs", "clients/desktop/account-browser.ps1", "README.md"]) put(file, "original")
  execFileSync("git", ["add", "."], { cwd: root })
  const read = () => new BuildInputs(root).public()
  const original = read()
  const mobile = new BuildInputs(root).mobile()
  put("clients/app/App.native.tsx", "Mobile change")
  assert.deepEqual(read(), original, "native-only UI cannot invalidate desktop or web artifacts")
  assert.notDeepEqual(new BuildInputs(root).mobile(), mobile)
  put("README.md", "New documentation")
  assert.deepEqual(read(), original)
  put("clients/desktop/account-browser.ps1", "Windows change")
  const windows = read()
  assert.equal(windows.runtime, original.runtime)
  assert.equal(windows.glass, original.glass)
  assert.notEqual(windows.desktop["win32-x64"], original.desktop["win32-x64"])
  assert.equal(windows.desktop["darwin-arm64"], original.desktop["darwin-arm64"])
  assert.equal(windows.desktop["linux-x64"], original.desktop["linux-x64"])
  put("clients/app/index.ts", "Shared UI change")
  const glass = read()
  assert.equal(glass.runtime, original.runtime)
  assert.notEqual(glass.glass, original.glass)
  for (const key of Object.keys(glass.desktop)) assert.notEqual(glass.desktop[key], windows.desktop[key])
  put("memory/memory.ts", "Runtime change")
  const runtime = read()
  assert.notEqual(runtime.runtime, glass.runtime)
  assert.equal(runtime.glass, glass.glass)
  for (const key of Object.keys(runtime.desktop)) assert.notEqual(runtime.desktop[key], glass.desktop[key])
})
