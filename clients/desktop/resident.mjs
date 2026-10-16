export class Resident {
  #options
  #tray
  #quitting = false

  constructor(options) {
    this.#options = options
    this.#tray = new options.Tray(options.icon)
    this.#tray.on('click', () => this.open())
    this.#tray.on('double-click', () => this.open())
    options.window.on('close', event => {
      if (!this.#quitting) { event.preventDefault(); options.window.hide() }
    })
    options.app.on('activate', () => this.open())
    options.app.on('before-quit', () => { this.#quitting = true })
    this.refresh()
  }
  close() { this.#tray.destroy() }
  open() {
    const { window } = this.#options
    if (this.#quitting) return
    void this.#options.present?.().catch(this.#options.failed)
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  refresh() {
    const { Menu, app, machine } = this.#options
    this.#tray.setToolTip(`Berry · ${machine.status}`)
    this.#tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Berry', click: () => this.open() },
      { label: `Machine: ${machine.status}`, enabled: false },
      { type: 'separator' },
      { label: 'Quit Berry', click: () => app.quit() },
    ]))
  }
}

// A quit waits for the app's teardown, run once, and then ends the app whether
// or not the teardown confirmed every stop: no window waits to be reopened.
export function quitAfter(app, teardown) {
  let phase = 'running'
  app.on('before-quit', event => {
    if (phase === 'closed') return
    event.preventDefault()
    if (phase === 'closing') return
    phase = 'closing'
    const closed = () => { phase = 'closed'; app.quit() }
    void teardown().then(closed, closed)
  })
}
