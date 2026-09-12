const field = id => document.getElementById(id)
const api = window.berryShell
async function run(operation) {
  field("status").textContent = "Starting your local machine…"
  field("start").disabled = field("resume").disabled = true
  try {
    const result = await operation()
    if (!result.ok) throw new Error(result.error)
  } catch (error) { field("status").textContent = error.message }
  finally { field("start").disabled = field("resume").disabled = false }
}
field("setup").addEventListener("submit", event => {
  event.preventDefault()
  void run(() => api.localConfigure({ provider: field("provider").value, model: field("model").value.trim(), key: field("key").value.trim(),
    context: Number(field("context").value), maxOutput: Number(field("output").value) }))
})
field("resume").addEventListener("click", () => { void run(() => api.localStart()) })
field("provider").addEventListener("change", () => { field("model").value = field("provider").value === "openai" ? "gpt-4o-mini" : "openai/gpt-4o-mini" })
void api.localStatus().then(status => {
  field("storage").textContent = status.persistent ? "Your API key is encrypted using this operating system’s credential storage." : "Secure credential storage is unavailable. Your key will be kept only until you quit Berry."
  field("resume").hidden = !status.configured
})
