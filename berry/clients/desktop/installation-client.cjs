const os = require("node:os")

class InstallationConfigurationError extends Error {}

// Platform names are API identifiers, not architecture. Query the native OS
// separately from the application's architecture (which may be emulated).
function installationLabel(system = os, applicationArchitecture = process.arch) {
  const platform = system.platform()
  const name = { win32: "Windows", darwin: "macOS", linux: "Linux" }[platform] ?? system.type()
  const machine = system.machine()
  const architecture = { AMD64: "x64", x86_64: "x64", aarch64: "arm64", ARM64: "arm64" }[machine] ?? machine
  const host = system.hostname().replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 32)
  return `${host || "Berry Desktop"} · ${name} · ${architecture}${architecture === applicationArchitecture ? "" : ` (app ${applicationArchitecture})`}`.slice(0, 80)
}

/** Account UI and local inference use different credentials, even on the same computer. */
class InstallationClient {
  #origin
  #fetch
  constructor(origin, fetch) {
    const url = new URL(origin)
    if (url.origin !== origin || url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))) throw new Error("Choose an HTTPS account server.")
    this.#origin = origin
    this.#fetch = fetch
  }

  async #request(path, { token, body, signal, method = "POST", human = false } = {}) {
    const response = await this.#fetch(this.#origin + path, { method, redirect: "error", credentials: human ? "include" : "omit",
      headers: { origin: this.#origin, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) })
    const chunks = []
    let size = 0
    if (response.body) for await (const chunk of response.body) {
      size += chunk.length
      if (size > 131072) throw new Error("Account response exceeded its bound.")
      chunks.push(chunk)
    }
    if (!response.ok) {
      const error = new Error(response.status === 401 || response.status === 403 ? "Sign in again to reconnect this installation." : "Could not connect to your account. Please try again.")
      error.status = response.status
      throw error
    }
    return { data: size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined, bearer: response.headers.get("set-auth-token") }
  }

  async pair(oneTimeToken, previous, signal) {
    const signed = await this.#request("/api/auth/one-time-token/verify", { body: { token: oneTimeToken }, signal, human: true })
    const accountId = signed.data?.user?.id
    if (!signed.bearer || typeof accountId !== "string") throw new Error("Account sign-in did not return an identity.")
    // Human authority is used only during this handoff. It is never returned or persisted here.
    const old = InstallationClient.valid(previous) && previous.origin === this.#origin && previous.accountId === accountId ? previous : undefined
    let paired
    if (old) {
      try { paired = (await this.#request(`/api/installations/${old.installationId}/credentials`, { token: signed.bearer, signal })).data }
      catch (error) { if (error.status !== 404) throw error }
    }
    if (!paired) paired = (await this.#request("/api/installations", { token: signed.bearer, body: { label: installationLabel() }, signal })).data
    try { await this.#request("/api/account/trial", { token: signed.bearer, body: {}, signal }) }
    catch (error) { if (![402, 403, 409].includes(error.status)) throw error }
    const provisional = { kind: "cloud", origin: this.#origin, accountId, email: signed.data.user.email,
      installationId: paired.installation.id, token: paired.token, expiresAt: paired.installation.expiresAt }
    return this.renew(provisional, signal)
  }

  async renew(configuration, signal) {
    if (configuration.origin !== this.#origin) throw new Error("Installation belongs to another account server.")
    const { data } = await this.#request("/api/installations/renew", { token: configuration.token, body: { label: installationLabel() }, signal })
    if (data.accountId !== configuration.accountId || data.installation.id !== configuration.installationId) throw new InstallationConfigurationError("Installation identity changed.")
    const next = { ...configuration, expiresAt: data.installation.expiresAt, runtime: data.runtime }
    if (!InstallationClient.valid(next)) throw new InstallationConfigurationError("The account server returned an unsupported installation configuration. Update Berry and try again.")
    return next
  }

  /** Holds the key's lifetime door open and returns when it closes; a refusal is thrown with its status. The door
   * beats every ten seconds, so one that says nothing for three beats is a dead connection, not a standing key. */
  async watch(configuration, signal) {
    if (configuration.origin !== this.#origin) throw new Error("Installation belongs to another account server.")
    const response = await this.#fetch(this.#origin + "/api/installations/lifetime", { method: "GET", redirect: "error", credentials: "omit",
      headers: { origin: this.#origin, authorization: `Bearer ${configuration.token}` }, signal })
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      throw Object.assign(new Error("The installation's lifetime door is closed."), { status: response.status })
    }
    const reader = response.body.getReader()
    try {
      for (;;) {
        let timer
        const quiet = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("The installation's lifetime door went quiet.")), 35_000) })
        try { if ((await Promise.race([reader.read(), quiet])).done) return }
        finally { clearTimeout(timer) }
      }
    } finally { await reader.cancel().catch(() => {}) }
  }

  async fromSession(previous, signal) {
    const { data } = await this.#request("/api/auth/one-time-token/generate", { method: "GET", human: true, signal })
    return this.pair(data.token, previous, signal)
  }

  async identity(signal) {
    return (await this.#request("/api/auth/get-session", { method: "GET", human: true, signal })).data?.user?.id
  }

  static valid(value) {
    if (!value || value.kind !== "cloud" || typeof value.origin !== "string" || typeof value.accountId !== "string" || !value.accountId || value.accountId.length > 128 ||
      typeof value.email !== "string" || value.email.length > 320 || !/^berry_i_[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(value.token ?? "") ||
      value.token.split(".")[0] !== `berry_i_${value.installationId}` || !Number.isFinite(Date.parse(value.expiresAt)) ||
      typeof value.runtime?.catalog !== "string" || value.runtime.catalog.length > 65536 || typeof value.runtime.model !== "string") return false
    try {
      new InstallationClient(value.origin, () => {})
      const catalog = JSON.parse(value.runtime.catalog)
      const providers = Object.values(catalog.providers)
      const models = Object.values(catalog.models)
      // The shell fences credential destinations, not the number or names of
      // models. The public runtime owns catalog parsing and model semantics.
      return providers.length > 0 && models.length > 0 && Object.hasOwn(catalog.models, value.runtime.model) &&
        providers.every(provider => provider && ["openrouter", "berry"].includes(provider.protocol) &&
          provider.auth_env === "BERRY_CLOUD_TOKEN" && provider.base_url === `${value.origin}/api/inference` &&
          Object.keys(provider).sort().join() === "auth_env,base_url,protocol") &&
        models.every(model => model && typeof model.provider === "string" && Object.hasOwn(catalog.providers, model.provider))
    } catch { return false }
  }
}

module.exports = { InstallationClient, InstallationConfigurationError, installationLabel }
