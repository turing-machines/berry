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
    options.app.on('second-instance', () => this.open())
    options.app.on('before-quit', event => {
      if (this.#quitting) return
      event.preventDefault()
      this.#quitting = true
      void options.stop().then(() => { this.#tray.destroy(); options.app.quit() }, error => {
        this.#quitting = false
        options.failed(error)
        this.open()
      })
    })
    this.refresh()
  }
  open() {
    const { window } = this.#options
    if (this.#quitting) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    void this.#options.ensure().catch(this.#options.failed)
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
