/** Window visibility and application lifetime have different owners. */
class ResidentDesktop {
  #options
  #tray
  #quitting = false
  constructor(options) {
    this.#options = options
    const { app, window, Tray, icon } = options
    this.#tray = new Tray(icon)
    this.#tray.setToolTip("Berry")
    this.#tray.on("click", () => this.open())
    this.refresh()
    window.on("close", event => {
      if (this.#quitting) return
      event.preventDefault()
      if (options.preferences.read().background) window.hide()
      else app.quit()
    })
    app.on("activate", () => this.open())
    app.on("second-instance", () => this.open())
    app.on("before-quit", event => {
      if (this.#quitting) return
      event.preventDefault()
      this.#quitting = true
      void options.stop().catch(() => {}).finally(() => { this.#tray.destroy(); app.quit() })
    })
  }
  open() {
    if (this.#quitting) return
    const { window, ensure } = this.#options
    if (window.isMinimized()) window.restore()
    window.show(); window.focus()
    void ensure().catch(() => {})
  }
  refresh() {
    const { Menu, preferences, settings, app, retarget, diagnostics } = this.#options
    const { background, devCloud, devCloudOrigin } = preferences.read()
    this.#tray.setToolTip(devCloud ? `Berry — dev cloud at ${devCloudOrigin}` : "Berry")
    this.#tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Berry", click: () => this.open() },
      { label: "Settings", click: () => { this.open(); void settings().catch(() => {}) } },
      { type: "separator" },
      { label: "Keep running in background", type: "checkbox", checked: background,
        click: item => { preferences.write({ background: item.checked }); this.refresh() } },
      // The switch pairs this same machine with the Cloud a developer runs on this computer; Settings → Desktop holds the address.
      { label: `Dev cloud (${new URL(devCloudOrigin).host})`, type: "checkbox", checked: devCloud,
        click: item => { preferences.write({ devCloud: item.checked }); this.refresh(); void retarget?.().catch(() => {}) } },
      ...(devCloud && diagnostics ? [{ label: "Dev cloud diagnostics", click: () => diagnostics() }] : []),
      { type: "separator" },
      { label: "Quit Berry", click: () => app.quit() },
    ]))
  }
}
module.exports = { ResidentDesktop }
