import assert from "node:assert/strict"
import test from "node:test"
import { EventEmitter } from "node:events"
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SealedFileSecrets } from "../adapters/secrets/sealed-file.ts"
import { HostKeyCustody, processChannel, type CustodyRequest } from "../adapters/secrets/host-custody.ts"
import { CloudKeyCustody } from "../adapters/secrets/cloud-custody.ts"
import { secretsConformance } from "./secrets-conformance.ts"

const { DesktopKeyCustody, UNAVAILABLE } = createRequire(import.meta.url)("../clients/desktop/key-custody.cjs") as {
  DesktopKeyCustody: new (file: string, storage: SafeStorage) => { answer(message: CustodyRequest): { bytes: string } | { refused: string } }
  UNAVAILABLE: string
}

type SafeStorage = Readonly<{ isEncryptionAvailable(): boolean; getSelectedStorageBackend?(): string; encryptString(text: string): Buffer; decryptString(bytes: Buffer): string }>
const directory = (): string => mkdtempSync(join(tmpdir(), "berry-custody-"))

/** Electron's safeStorage as far as the custody uses it: a keychain that seals strings with a key of its own. */
const keychain = (backend = "gnome_libsecret"): SafeStorage => {
  const key = randomBytes(32)
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => backend,
    encryptString: text => { const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), sealed]) },
    decryptString: bytes => { const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(12, 28)); return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8") },
  }
}

/** The shell's side of the IPC and the runtime's, as Electron's fork gives them: each send lands on the other's
 * `message` listeners on a later turn. */
const ipcPair = (answer: (message: CustodyRequest & { nonce: string }) => unknown) => {
  const runtime = new EventEmitter() as EventEmitter & { send(message: unknown): boolean; connected: boolean }
  runtime.connected = true
  runtime.send = message => {
    const held = message as CustodyRequest & { kind: string; nonce: string }
    setImmediate(() => {
      // A stray message first: the channel settles only on its own nonce.
      runtime.emit("message", { kind: "custody", nonce: "another-question", bytes: "AAAA" })
      const reply = answer(held)
      if (reply !== undefined) runtime.emit("message", { kind: "custody", nonce: held.nonce, ...(reply as object) })
    })
    return true
  }
  return runtime
}

const desktop = (storage: SafeStorage = keychain(), file = join(directory(), "secrets-custody.bin")) => {
  const shell = new DesktopKeyCustody(file, storage)
  return { file, custody: HostKeyCustody.overProcess(ipcPair(message => shell.answer(message))) }
}

test("the Desktop custody wraps a data key through the shell's keychain over the runtime's IPC, bound to its machine", async () => {
  const { file, custody } = desktop()
  const key = new Uint8Array(randomBytes(32))
  const wrapped = await custody.wrap(key, "machine-a")
  assert.deepEqual(await custody.unwrap(wrapped, "machine-a"), key)
  await assert.rejects(custody.unwrap(wrapped, "machine-b"), /does not open this machine's data key/, "a wrapped key carried to another machine does not open")
  const kept = readFileSync(file)
  assert.ok(!kept.includes(Buffer.from(key)) && !kept.toString("latin1").includes(Buffer.from(key).toString("base64")), "the shell's own key rests sealed by the keychain, and the data key never on disk")
})

test("a system without a keychain, or with only the basic_text store, keeps no key: the custody refuses with words the Keys pane shows", async () => {
  const bare: SafeStorage = { ...keychain(), getSelectedStorageBackend: () => "basic_text" }
  const { custody } = desktop(bare)
  await assert.rejects(custody.wrap(new Uint8Array(32), "machine-a"), (error: Error) => error.message === UNAVAILABLE)
  const none: SafeStorage = { ...keychain(), isEncryptionAvailable: () => false }
  const store = new SealedFileSecrets(join(directory(), "secrets"), desktop(none).custody, "machine-a")
  await assert.rejects(store.write({ name: "API_TOKEN", uses: ["exec"], hint: "5678", updated: "2026-09-24T00:00:00.000Z" }, "tok-12345678"), /no keychain for keys/)
})

test("the IPC channel settles on its own nonce, refuses when the host is gone, and bounds a silent host", async () => {
  const gone = Object.assign(new EventEmitter(), { send: () => true, connected: false })
  await assert.rejects(processChannel(gone)({ op: "wrap", bytes: "AAAA", context: "machine-a" }), /not connected/)
  const silent = ipcPair(() => undefined)
  await assert.rejects(processChannel(silent, 30)({ op: "wrap", bytes: "AAAA", context: "machine-a" }), /no answer/)
  assert.equal(silent.listenerCount("message"), 0, "an unanswered question leaves no listener behind")
})

/** The Cloud's door as far as the custody speaks it: `/api/services/secrets/wrap|unwrap`, the machine named by its
 * credential, the seal bound to that machine and the context. */
const cloudDoor = (tokens: Readonly<Record<string, string>>): typeof fetch => {
  const key = randomBytes(32)
  return async (input, init) => {
    const url = new URL(String(input))
    const machine = tokens[(new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "")]
    if (machine === undefined) return Response.json({ error: { code: "authentication_required" } }, { status: 401 })
    const body = JSON.parse(String(init?.body)) as { key?: string; wrapped?: string; context: string }
    const aad = Buffer.from(`berry-secret-custody:v1\0${machine}\0${body.context}`)
    if (url.pathname === "/api/services/secrets/wrap") {
      const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv)
      cipher.setAAD(aad)
      const sealed = Buffer.concat([cipher.update(Buffer.from(body.key!, "base64")), cipher.final()])
      return Response.json({ wrapped: Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64") })
    }
    const wrapped = Buffer.from(body.wrapped!, "base64"), decipher = createDecipheriv("aes-256-gcm", key, wrapped.subarray(0, 12))
    decipher.setAAD(aad)
    decipher.setAuthTag(wrapped.subarray(12, 28))
    try { return Response.json({ key: Buffer.concat([decipher.update(wrapped.subarray(28)), decipher.final()]).toString("base64") }) }
    catch { return Response.json({ error: { code: "wrapped_key_foreign" } }, { status: 409 }) }
  }
}

test("the Cloud custody asks the machine's services door, and another machine's credential does not open its key", async () => {
  const door = cloudDoor({ "berry_p_a": "machine-a", "berry_p_b": "machine-b" })
  const mine = new CloudKeyCustody({ gateway: "https://cloud.example.com/api/services", token: "berry_p_a", fetch: door })
  const theirs = new CloudKeyCustody({ gateway: "https://cloud.example.com/api/services", token: "berry_p_b", fetch: door })
  const key = new Uint8Array(randomBytes(32))
  const wrapped = await mine.wrap(key, "machine-a")
  assert.deepEqual(await mine.unwrap(wrapped, "machine-a"), key)
  await assert.rejects(theirs.unwrap(wrapped, "machine-a"), /another machine wrapped it/)
  const stranger = new CloudKeyCustody({ gateway: "https://cloud.example.com/api/services", token: "berry_p_unknown", fetch: door })
  await assert.rejects(stranger.wrap(key, "machine-a"), (error: Error) => /authentication_required/.test(error.message) && !error.message.includes("berry_p_unknown"))
  assert.throws(() => new CloudKeyCustody({ gateway: "http://cloud.example.com/api/services", token: "t" }), /services door/)
  const unreachable = new CloudKeyCustody({ gateway: "https://cloud.example.com/api/services", token: "berry_p_a", fetch: async () => { throw new TypeError("fetch failed") } })
  await assert.rejects(unreachable.unwrap(wrapped, "machine-a"), /could not be reached: this machine's secrets stay closed/)
})

test("a sealed store under the Cloud's custody keeps no value and no data key in clear on the machine's disk", async () => {
  const root = directory(), value = "cloud-held-token-9f3a"
  const store = new SealedFileSecrets(join(root, "secrets"), new CloudKeyCustody({ gateway: "https://cloud.example.com/api/services", token: "berry_p_a", fetch: cloudDoor({ "berry_p_a": "machine-a" }) }), "machine-a")
  await store.write({ name: "API_TOKEN", uses: ["exec"], hint: "9f3a", updated: "2026-09-24T00:00:00.000Z" }, value)
  assert.equal(await store.read("API_TOKEN"), value)
  for (const name of readdirSync(join(root, "secrets"))) {
    const bytes = readFileSync(join(root, "secrets", name))
    assert.ok(!bytes.includes(Buffer.from(value)) && !bytes.toString("latin1").includes(Buffer.from(value).toString("base64")), `${name} holds no value in clear`)
  }
})

secretsConformance("sealed-file over the Desktop keychain", () => new SealedFileSecrets(join(directory(), "secrets"), desktop().custody, "machine-a"))
secretsConformance("sealed-file over the Cloud's custody", () => new SealedFileSecrets(join(directory(), "secrets"), new CloudKeyCustody({ gateway: "https://cloud.example.com/api/services", token: "berry_p_a", fetch: cloudDoor({ "berry_p_a": "machine-a" }) }), "machine-a"))
