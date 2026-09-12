const { parseJson } = require("./utils/parse-json.cjs")
const { errorMessage } = require("./utils/errors.cjs")

const { PageProtocol } = require("./page-protocol.cjs")
const { capturePage } = require("./page-capture.cjs")

/** Owns guest debugger attachments and their bounded host wires. */
class BrowserHosts {
  #bindings = new Map()
  #Socket

  constructor(Socket) { this.#Socket = Socket }

  release(url) { this.#bindings.get(url)?.() }
  close() { for (const dispose of this.#bindings.values()) dispose() }

  bind(guest, wireUrl) {
    return new Promise((resolve) => {
      this.#bindings.get(wireUrl)?.()
      // a pane never spawns windows: a popup would live outside the
      // dock; target=_blank and window.open navigate the pane itself
      guest.setWindowOpenHandler(({ url }) => {
        if (/^https?:/.test(url)) void guest.loadURL(url)
        return { action: "deny" }
      })
      try {
        if (!guest.debugger.isAttached()) guest.debugger.attach("1.3")
      } catch (error) {
        resolve({ ok: false, error: `debugger attach failed: ${errorMessage(error)}` })
        return
      }
      const wire = new this.#Socket(wireUrl)
      let disposed = false
      let commands = 0
      const deadlines = new Set()
      const timeout = setTimeout(() => {
        dispose()
        resolve({ ok: false, error: "browser host connection timed out" })
      }, 15000)
      const send = (value) => {
        if (wire.bufferedAmount > 64 * 1024 * 1024) dispose()
        else if (wire.readyState === this.#Socket.OPEN) wire.send(JSON.stringify(value))
      }
      const dispose = () => {
        if (disposed) return
        disposed = true
        clearTimeout(timeout)
        for (const deadline of deadlines) clearTimeout(deadline)
        if (this.#bindings.get(wireUrl) === dispose) this.#bindings.delete(wireUrl)
        guest.debugger.removeListener("message", onMessage)
        guest.debugger.removeListener("detach", dispose)
        guest.removeListener("before-input-event", onInput)
        guest.removeListener("before-mouse-event", onMouse)
        guest.removeListener("destroyed", dispose)
        try {
          if (guest.isDestroyed() === false && guest.debugger.isAttached()) guest.debugger.detach()
        } catch {}
        try {
          wire.close()
        } catch {}
      }
      const protocol = new PageProtocol({ debugger: guest.debugger, captureScreenshot: params => capturePage(guest, params) }, send)
      const onMessage = (_event, method, params, sessionId) => protocol.event(method, params, sessionId)
      const onInput = () => { if (commands === 0) send({ berryFocus: true }) }
      const onMouse = (_event, input) => {
        if (input.type === "mouseDown" || input.type === "mouseWheel") onInput()
      }
      guest.debugger.on("message", onMessage)
      guest.debugger.on("detach", dispose)
      guest.on("before-input-event", onInput)
      guest.on("before-mouse-event", onMouse)
      guest.once("destroyed", dispose)
      this.#bindings.set(wireUrl, dispose)
      wire.addEventListener("open", () => {
        if (disposed) { wire.close(); return }
        clearTimeout(timeout)
        this.#bindings.set(wireUrl, dispose)
        resolve({ ok: true })
      })
      wire.addEventListener("error", () => {
        dispose()
        resolve({ ok: false, error: "the machine's pane wire refused the connection" })
      })
      wire.addEventListener("close", () => {
        dispose()
        resolve({ ok: false, error: "browser host connection closed" })
      })
      wire.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return
        let command
        try {
          command = parseJson(event.data)
        } catch {
          return
        }
        if (typeof command !== "object" || command === null || typeof command.method !== "string") return
        const id = command.id
        const reply = (value) => send({ id, ...value, ...(command.sessionId ? { sessionId: command.sessionId } : {}) })
        if (commands >= 32) {
          reply({ error: { code: -32000, message: "Browser command limit reached" } })
          return
        }
        commands += 1
        const deadline = setTimeout(dispose, 60000)
        deadlines.add(deadline)
        protocol.command(command)
          .then((result) => reply({ result }))
          .catch((error) => reply({ error: { code: -32000, message: errorMessage(error) } }))
          .finally(() => {
            commands -= 1
            clearTimeout(deadline)
            deadlines.delete(deadline)
          })
      })
    })
  }

}

module.exports = { BrowserHosts }
