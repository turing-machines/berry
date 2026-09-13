import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { parseJson } from "../../utils/parse-json.cjs"
import { isJsonObject } from "../../utils/json.ts"
import type { BrowserSession, BrowserPeer } from "../../world/browser.ts"
import { Casts } from "../../world/cast.ts"

/** A host-supplied process renders a page; its pixels bypass process journals and Memory. */
export class ProcessBrowserHost {
  readonly #command: readonly string[]
  readonly #casts: Casts
  readonly #active = new Set<() => Promise<void>>()

  constructor(command: readonly string[], casts: Casts) {
    if (!command.length || command.some(part => !part || part.includes("\0")) || command.join(" ").length > 8192) throw new Error("browser host needs an explicit bounded command")
    this.#command = [...command]
    this.#casts = casts
  }

  open(session: BrowserSession): void {
    const cast = this.#casts.open(session.title, true)
    session.display(cast.view)
    const child: ChildProcessWithoutNullStreams = spawn(this.#command[0]!, this.#command.slice(1), {
      stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/local/bin:/usr/bin:/bin" },
    })
    let ended = false, connected = false, pending = "", diagnostics = "", detach = (): void => {}
    let stop: Promise<void> | undefined
    const commands = new Set<number>()
    const dispose = (): Promise<void> => {
      if (stop) return stop
      ended = true
      clearTimeout(startup); clearInterval(heartbeat)
      detach()
      this.#casts.close(cast)
      child.stdin.end()
      stop = new Promise(resolve => {
        const timer = setTimeout(() => { child.kill("SIGKILL"); child.stdout.destroy(); child.stderr.destroy(); resolve() }, 5000)
        child.once("close", () => { clearTimeout(timer); resolve() })
        if (child.exitCode !== null || child.signalCode !== null) { clearTimeout(timer); resolve() }
      })
      void stop.finally(() => this.#active.delete(dispose))
      return stop
    }
    const fail = (message: string): void => { if (!ended) { session.fail(message); void dispose() } }
    const send = (value: unknown): void => {
      if (ended) return
      const line = JSON.stringify(value) + "\n"
      if (Buffer.byteLength(line) > 8 * 1024 * 1024 || child.stdin.writableLength > 8 * 1024 * 1024) { fail("Browser input exceeds its bound"); return }
      child.stdin.write(line)
    }
    const peer: BrowserPeer = {
      close: () => { void dispose() },
      send: message => {
        const value = parseJson(message)
        if (!isJsonObject(value) || !Number.isSafeInteger(value["id"])) throw new Error("browser command needs an integer id")
        const reply = (text: string): void => session.fromHost(peer, JSON.stringify({ id: value["id"], ...(typeof value["sessionId"] === "string" ? { sessionId: value["sessionId"] } : {}), error: { code: -32000, message: text } }))
        if (commands.size >= 32) { reply("Browser command limit reached"); return }
        const guard = cast.guard("before")
        if (!isJsonObject(guard) || guard["allow"] !== true) { reply("The user is controlling this browser; retry after they release it"); return }
        commands.add(Number(value["id"]))
        send({ kind: "command", value })
      },
    }
    const startup = setTimeout(() => fail("Browser did not start within 15000 ms"), 15_000)
    const heartbeat = setInterval(() => send({ kind: "heartbeat" }), 5000)
    this.#active.add(dispose)
    child.stdin.on("error", () => fail("Browser input disconnected"))
    child.once("error", () => fail("Browser host could not start"))
    child.once("close", () => fail("Browser process ended; close this tab and open it again" + (diagnostics ? ": " + diagnostics.slice(-300) : "")))
    // Diagnostics are not page output and must not accumulate in host memory.
    child.stderr.on("data", (bytes: Buffer) => { diagnostics = (diagnostics + bytes.toString()).slice(-2048) })
    send({ kind: "start", url: session.url })
    const unfeed = cast.attach("feed", { close: () => { if (!ended) fail("Browser display ended") }, send: (event, value) => send({ kind: event, value }) })
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      if (ended) return
      try {
        pending += chunk
        if (Buffer.byteLength(pending) > 16 * 1024 * 1024) throw new Error("Browser output exceeds its bound")
        let at: number
        while ((at = pending.indexOf("\n")) >= 0) {
          const value = parseJson(pending.slice(0, at)); pending = pending.slice(at + 1)
          if (!isJsonObject(value)) throw new Error("Invalid browser response")
          if (value["kind"] === "ready" && !connected) {
            connected = true; clearTimeout(startup)
            detach = session.host(peer, "process")
          } else if (value["kind"] === "frame") cast.frame(value["value"]!)
          else if (value["kind"] === "cdp" && isJsonObject(value["value"])) {
            const cdp = value["value"]
            if ("id" in cdp) {
              if (!commands.delete(Number(cdp["id"]))) throw new Error("Unknown browser reply")
              if (!commands.size) cast.guard("after")
              session.fromHost(peer, JSON.stringify(cdp))
            } else session.fromHost(peer, JSON.stringify(cdp))
          } else if (value["kind"] === "fault") throw new Error("Browser page operation failed: " + String(value["message"]).slice(0, 300))
          else throw new Error("Invalid browser response")
        }
      } catch (error) { fail(error instanceof Error ? error.message : "Invalid browser response") }
    })
    void child.once("close", unfeed)
  }

  async close(): Promise<void> { await Promise.all([...this.#active].map(stop => stop())) }
}
