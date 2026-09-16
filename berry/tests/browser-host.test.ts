import assert from "node:assert/strict"
import test, { mock } from "node:test"
import { createRequire } from "node:module"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))

/** The desktop's host module as the package lays it out: beside the page protocol, the capture and the shared utils. */
const hostModule = (): { BrowserHosts: new (Socket: unknown) => { bind(guest: unknown, wire: string): Promise<{ ok: boolean; error?: string }>; close(): void } } => {
  // Under the repository's own node_modules, so the shared utils find their dependencies as the package does.
  mkdirSync(join(ROOT, "node_modules", ".cache"), { recursive: true })
  const directory = mkdtempSync(join(ROOT, "node_modules", ".cache", "berry-browser-host-"))
  mkdirSync(join(directory, "utils"))
  copyFileSync(join(ROOT, "clients", "desktop", "browser-host.cjs"), join(directory, "browser-host.cjs"))
  copyFileSync(join(ROOT, "clients", "desktop", "page-capture.cjs"), join(directory, "page-capture.cjs"))
  copyFileSync(join(ROOT, "adapters", "browser", "page-protocol.cjs"), join(directory, "page-protocol.cjs"))
  for (const name of ["parse-json.cjs", "errors.cjs"]) copyFileSync(join(ROOT, "utils", name), join(directory, "utils", name))
  const module = createRequire(import.meta.url)(join(directory, "browser-host.cjs"))
  rmSync(directory, { recursive: true, force: true })
  return module
}

type Message = Readonly<{ id?: number; result?: unknown; error?: Readonly<{ message: string }>; berryFocus?: boolean }>

/** The machine's host wire as the shell sees it: what the host sends is read back as JSON. */
class FakeSocket {
  static OPEN = 1
  static last: FakeSocket | undefined
  readyState = 1
  bufferedAmount = 0
  readonly sent: Message[] = []
  readonly #listeners = new Map<string, ((event: unknown) => void)[]>()
  readonly url: string
  constructor(url: string) { this.url = url; FakeSocket.last = this }
  addEventListener(type: string, listener: (event: unknown) => void): void { this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]) }
  send(text: string): void { this.sent.push(JSON.parse(text) as Message) }
  close(): void { this.readyState = 3 }
  emit(type: string, event: unknown = {}): void { for (const listener of this.#listeners.get(type) ?? []) listener(event) }
}

/** A guest webview whose debugger answers every command at once, except the one that never returns. */
const fakeGuest = () => {
  const guest = {
    attached: false,
    detached: 0,
    debugger: {
      isAttached: () => guest.attached,
      attach: () => { guest.attached = true },
      detach: () => { guest.attached = false; guest.detached += 1 },
      on: () => undefined,
      removeListener: () => undefined,
      sendCommand: async (method: string) => method === "Runtime.evaluate" ? new Promise<never>(() => undefined) : { method },
    },
    setWindowOpenHandler: () => undefined,
    on: () => undefined,
    once: () => undefined,
    removeListener: () => undefined,
    isDestroyed: () => false,
  }
  return guest
}

const settled = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

test("a desktop host answers a command that never returns and keeps the page for the commands after it", async () => {
  const { BrowserHosts } = hostModule()
  mock.timers.enable({ apis: ["setTimeout"] })
  const hosts = new BrowserHosts(FakeSocket)
  try {
    const guest = fakeGuest()
    const binding = hosts.bind(guest, "wss://machine.example/browser/token/host?client=glass")
    const wire = FakeSocket.last!
    wire.emit("open")
    assert.deepEqual(await binding, { ok: true })
    wire.emit("message", { data: JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "hang()" }, sessionId: "berry-page" }) })
    wire.emit("message", { data: JSON.stringify({ id: 2, method: "DOM.getDocument", sessionId: "berry-page" }) })
    await settled()
    assert.deepEqual(wire.sent.find(message => message.id === 2)?.result, { method: "DOM.getDocument" }, "the other command answers meanwhile")
    assert.equal(wire.sent.some(message => message.id === 1), false, "the hanging one has not answered yet")
    mock.timers.tick(60_000)
    assert.match(wire.sent.find(message => message.id === 1)?.error?.message ?? "", /timed out after 60000 ms/, "the minute answers for it")
    assert.equal(guest.attached, true, "the page stands")
    assert.equal(guest.detached, 0)
    assert.equal(wire.readyState, FakeSocket.OPEN, "the wire stands")
    wire.emit("message", { data: JSON.stringify({ id: 3, method: "DOM.getDocument", sessionId: "berry-page" }) })
    await settled()
    assert.deepEqual(wire.sent.find(message => message.id === 3)?.result, { method: "DOM.getDocument" }, "the page goes on answering")
    assert.equal(wire.sent.filter(message => message.id === 1).length, 1, "a late answer, were it to come, would not answer twice")
  } finally {
    hosts.close()
    mock.timers.reset()
  }
})
