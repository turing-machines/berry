const fs = require("node:fs")
const path = require("node:path")

/** The Cloud a developer runs on this computer; Settings → Desktop holds the address, the tray holds the switch. */
const DEV_CLOUD_ORIGIN = "http://127.0.0.1:8788"

/** An account server this installation may pair with: HTTPS anywhere, plain HTTP only on this computer's loopback. */
function cloudOrigin(value) {
  const refuse = () => { throw new Error("The Cloud address must be an origin such as https://app.example or http://127.0.0.1:8788") }
  if (typeof value !== "string" || value.length > 256) refuse()
  let url
  try { url = new URL(value) } catch { refuse() }
  if (url.origin !== value || url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))) refuse()
  return value
}

const BOOLEANS = ["background", "automaticUpdates", "devCloud"]

/** Installation preferences live outside account settings and machine resets. */
class DesktopPreferences {
  #file
  #value = { background: true, automaticUpdates: true, devCloud: false, devCloudOrigin: DEV_CLOUD_ORIGIN }
  constructor(file) {
    this.#file = file
    try {
      const stored = JSON.parse(fs.readFileSync(file, "utf8"))
      let devCloudOrigin = DEV_CLOUD_ORIGIN
      try { devCloudOrigin = cloudOrigin(stored.devCloudOrigin) } catch {}
      this.#value = { background: stored.background !== false, automaticUpdates: stored.automaticUpdates !== false, devCloud: stored.devCloud === true, devCloudOrigin }
    } catch {}
  }
  read() { return { ...this.#value } }
  /** The account server this installation pairs with: the distribution's, or the dev Cloud while that is ticked. */
  cloud(distribution) { return this.#value.devCloud ? this.#value.devCloudOrigin : distribution }
  write(value) {
    if (!value || typeof value !== "object") throw new Error("Desktop preferences must be an object of settings")
    const next = { ...this.#value }
    for (const [key, item] of Object.entries(value)) {
      if (BOOLEANS.includes(key)) { if (typeof item !== "boolean") throw new Error("Desktop preferences must be boolean settings"); next[key] = item }
      else if (key === "devCloudOrigin") next.devCloudOrigin = cloudOrigin(item)
      else throw new Error("Unknown desktop preference")
    }
    fs.mkdirSync(path.dirname(this.#file), { recursive: true })
    fs.writeFileSync(this.#file + ".next", JSON.stringify(next), { mode: 0o600, flush: true })
    fs.renameSync(this.#file + ".next", this.#file)
    this.#value = next
    return this.read()
  }
}
module.exports = { DesktopPreferences, DEV_CLOUD_ORIGIN, cloudOrigin }
