import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const { LocalSettings } = createRequire(import.meta.url)("../clients/desktop/local-settings.cjs")
test("unavailable or basic-text OS storage never persists a provider secret", () => {
  const root = mkdtempSync(join(tmpdir(), "berry-credentials-"))
  try {
    for (const available of [false, true]) {
      const file = join(root, "key")
      const storage = new LocalSettings(file, { isEncryptionAvailable: () => available, getSelectedStorageBackend: () => "basic_text", encryptString: () => { throw new Error("must not encrypt") } })
      storage.write({ key: "provider-secret" })
      assert.equal(storage.read().key, "provider-secret")
      assert.equal(existsSync(file), false)
    }
    const secure = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "test-encrypted", encryptString: () => Buffer.from("opaque"), decryptString: () => '{"key":"provider-secret"}' }
    new LocalSettings(join(root, "secure"), secure).write({ key: "provider-secret" })
    assert.equal(readFileSync(join(root, "secure"), "utf8"), "opaque")
    assert.equal(new LocalSettings(join(root, "secure"), secure).read().key, "provider-secret")
    const removable = new LocalSettings(join(root, "secure"), secure)
    removable.write({ key: "provider-secret" })
    removable.clear()
    assert.equal(removable.read(), undefined)
    assert.equal(existsSync(join(root, "secure")), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
