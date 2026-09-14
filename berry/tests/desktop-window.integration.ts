import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { _electron } from "playwright"

test("packaged Desktop hides without exiting, reopens and honors the persisted close preference", { skip: !process.env.BERRY_TEST_DESKTOP, timeout: 60000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-window-"))
  const desktop = await _electron.launch({ executablePath: process.env.BERRY_TEST_DESKTOP!, args: [`--user-data-dir=${directory}`], timeout: 20000 })
  try {
    const page = await desktop.firstWindow()
    await page.waitForURL(/\/account/, { waitUntil: "domcontentloaded", timeout: 20000 })
    assert.deepEqual(await page.evaluate(() => (globalThis as any).berryShell.desktopPreferences()), { background: true })
    await desktop.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.close() })
    assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible()), false)
    await desktop.evaluate(({ app }) => { app.emit("second-instance", {}, [], "") })
    assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible()), true)
    await page.evaluate(() => (globalThis as any).berryShell.desktopPreferences({ background: false }))
    const exited = desktop.waitForEvent("close")
    await desktop.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.close() }).catch(() => {})
    await exited
  } finally {
    await desktop.close().catch(() => {})
    rmSync(directory, { recursive: true, force: true })
  }
})
