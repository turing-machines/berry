import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { parseJson } from "../../utils/parse-json.cjs"
import { isJsonObject } from "../../utils/json.ts"
import { BROWSER_START_MS, type BrowserSession, type BrowserPeer } from "../../world/browser.ts"
import { Casts } from "../../world/cast.ts"

/** How much sooner than the machine's wall the host's own start bound falls, so its words about the step it stalled
 * on reach the machine before the wall says only that the time ran out. */
const HOST_WORDS_MS = 5_000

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
    let ended = false, connected = false, pending = "", diagnostics = "", step: string | undefined, detach = (): void => {}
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
    // The bound is the session's; a start that passed it says what stood: whether the host process ran, the last step
    // it reached and what it wrote.
    const startup = setTimeout(() => fail(`Browser did not start within ${BROWSER_START_MS} ms: the host process ${child.pid === undefined ? "was not started" : "ran"}${step === undefined ? "" : `, its last step "${step}"`}, and ${diagnostics.trim() ? `wrote: ${diagnostics.trim().slice(-300)}` : "wrote nothing on stderr"}`), BROWSER_START_MS)
    const heartbeat = setInterval(() => send({ kind: "heartbeat" }), 5000)
    this.#active.add(dispose)
    // A broken stdin is the process ending; its close says how, and a host that lives on unheard ends by its own lease.
    child.stdin.on("error", () => {})
    // A process that ends says how: its exit code or signal and the tail of its stderr. One that ends before a page
    // stood is the machine's standing state and is said as one: "close this tab and open it again", with nothing to act
    // on, had the model open seven times in a row, each ending the same way in 138-313 ms (hosted 2026-09-19).
    const ending = (how: string): string => connected ? `Browser process ${how}` :
      `The browser cannot start on this machine, and opening again ends the same way until the cause is removed: its host process ${how}`
    child.once("error", error => fail(ending(`could not be run (${(error as NodeJS.ErrnoException).code ?? error.message})`)))
    child.once("close", (code, signal) => fail(ending((signal ? `was ended by ${signal}` : `exited with code ${code}`) + (diagnostics.trim() ? `: ${diagnostics.trim().slice(-300)}` : ", its stderr empty"))))
    // Diagnostics are not page output and must not accumulate in host memory.
    child.stderr.on("data", (bytes: Buffer) => { diagnostics = (diagnostics + bytes.toString()).slice(-2048) })
    send({ kind: "start", url: session.url, within: BROWSER_START_MS - HOST_WORDS_MS })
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
          } else if (value["kind"] === "milestone" && typeof value["value"] === "string") step = value["value"].slice(0, 200)
          else if (value["kind"] === "frame") cast.frame(value["value"]!)
          else if (value["kind"] === "cdp" && isJsonObject(value["value"])) {
            const cdp = value["value"]
            if ("id" in cdp) {
              if (!commands.delete(Number(cdp["id"]))) throw new Error("Unknown browser reply")
              if (!commands.size) cast.guard("after")
              session.fromHost(peer, JSON.stringify(cdp))
            } else session.fromHost(peer, JSON.stringify(cdp))
          } else if (value["kind"] === "fault") throw new Error((connected ? "Browser page operation failed: " : "The browser did not start: ") + String(value["message"]).slice(0, 300))
          else throw new Error("Invalid browser response")
        }
      } catch (error) { fail(error instanceof Error ? error.message : "Invalid browser response") }
    })
    void child.once("close", unfeed)
  }

  async close(): Promise<void> { await Promise.all([...this.#active].map(stop => stop())) }
}
