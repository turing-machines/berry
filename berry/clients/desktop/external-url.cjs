/** The desktop shell's final egress gate. Renderer content may ask to open a
 * window, but only an absolute web URL may cross into the operating system.
 * In particular, a relative Markdown href resolved under berry://app is still
 * an internal app URL, never a candidate for shell.openExternal. */
const externalHttpUrl = (raw) => {
  try {
    const url = new URL(raw)
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined
  } catch {
    return undefined
  }
}

module.exports = { externalHttpUrl }
