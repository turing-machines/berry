const { createServer } = require("node:http")
const { randomBytes } = require("node:crypto")

/** External-browser handoff. Only an unpredictable loopback callback can finish this attempt. */
class AccountLogin {
  #options
  #cancel
  #running
  constructor(options) { this.#options = options }

  run(provider) {
    if (this.#running) return Promise.reject(new Error("Sign-in is already open in your browser"))
    this.#running = this.#run(provider).finally(() => { this.#running = undefined })
    return this.#running
  }

  async #run(provider) {
    if (provider !== undefined && !["google", "apple"].includes(provider)) throw new Error("Unsupported sign-in provider")
    if (this.#cancel) throw new Error("Sign-in is already open in your browser")
    const { origin, open, redeem, timeoutMs = 180000 } = this.#options
    const state = randomBytes(32).toString("base64url")
    let finish
    const completed = new Promise((resolve, reject) => { finish = error => error ? reject(error) : resolve() })
    // Attach rejection handling before opening the external browser or awaiting listen.
    completed.catch(() => {})
    let accepting = true
    const lifetime = new AbortController()
    let callback
    let exchange
    const server = createServer({ requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 8192 }, (request, response) => {
      response.setHeader("cache-control", "no-store")
      response.setHeader("referrer-policy", "no-referrer")
      response.setHeader("content-type", "text/plain; charset=utf-8")
      response.setHeader("content-security-policy", "default-src 'none'; frame-ancestors 'none'")
      const url = new URL(request.url ?? "/", "http://loopback")
      if (!callback || request.headers.host !== new URL(callback).host || request.method !== "GET" || url.pathname !== `/complete/${state}`) {
        response.writeHead(404); response.end(); return
      }
      const token = url.searchParams.get("token")
      if (!accepting || !token || !/^[A-Za-z0-9_-]{32}$/.test(token) || [...url.searchParams.keys()].length !== 1) {
        response.writeHead(400); response.end("Invalid or completed sign-in."); return
      }
      accepting = false
      exchange = Promise.resolve().then(() => redeem(token, lifetime.signal)).then(() => {
        response.end("You are signed in. Return to Berry.")
        finish()
      }, () => {
        response.writeHead(400); response.end("Sign-in could not be completed. Try again in Berry.")
        finish(new Error("Sign-in could not be completed. Try again."))
      })
    })
    this.#cancel = () => { lifetime.abort(); finish(new Error("Sign-in cancelled")) }
    const timer = setTimeout(() => { lifetime.abort(); finish(new Error("Sign-in timed out. Try again.")) }, timeoutMs)
    try {
      await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
      callback = `http://127.0.0.1:${server.address().port}/complete/${state}`
      const url = new URL("/account", origin)
      url.searchParams.set("desktop", callback)
      if (provider !== undefined) url.searchParams.set("provider", provider)
      await Promise.race([open(url.href, lifetime.signal), completed])
      await completed
    } finally {
      accepting = false
      lifetime.abort()
      clearTimeout(timer)
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      await exchange
      this.#cancel = undefined
    }
  }

  async cancel() {
    this.#cancel?.()
    // Do not admit a new identity attempt until the previous callback and exchange have stopped.
    await this.#running?.catch(() => {})
  }

  close() { return this.cancel() }
}

module.exports = { AccountLogin }
