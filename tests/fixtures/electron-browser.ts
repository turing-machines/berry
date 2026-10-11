import {EventEmitter} from 'node:events'

// Controlled native boundary for lifetime tests. The real BrowserHost module
// and its WebSocket server run unchanged; this fixture supplies Electron handles.
export const views: WebContentsView[] = []
export let rejectDebugger = false
export function reset() {views.length = 0; rejectDebugger = false}
export function failDebugger() {rejectDebugger = true}

class Page extends EventEmitter {
  readonly load = Promise.withResolvers<void>()
  readonly id = views.length + 1
  closed = false
  readonly debugger = Object.assign(new EventEmitter(), {
    isAttached: () => false,
    attach: () => {}, detach: () => {},
    sendCommand: async (method: string) => {
      if (rejectDebugger) throw new Error('Controlled native debugger failure')
      if (method === 'Target.getTargetInfo') return {targetInfo: {targetId: String(this.id)}}
      if (method === 'Page.getFrameTree') return {frameTree: {frame: {id: 'frame-' + this.id}}}
      return {}
    },
  })
  constructor() {super(); this.on('-run-dialog', () => {})}
  async loadURL(_url: string) {await this.load.promise; if (this.closed) throw new Error('Native page closed')}
  isDestroyed() {return this.closed}
  getURL() {return 'about:blank'}
  getTitle() {return 'Controlled page'}
  setWindowOpenHandler(_handler: unknown) {}
  close() {if (this.closed) return; this.closed = true; this.load.resolve(); this.emit('destroyed')}
}
export class WebContentsView {
  readonly webContents = new Page()
  #bounds = {x: 0, y: 0, width: 1280, height: 800}
  constructor(_options: unknown) {views.push(this)}
  setBounds(bounds: {x: number; y: number; width: number; height: number}) {this.#bounds = bounds}
  getBounds() {return this.#bounds}
  setVisible(_value: boolean) {}
}
export class BrowserWindow extends EventEmitter {
  readonly children = new Set<WebContentsView>()
  readonly contentView = {addChildView: (view: WebContentsView) => {this.children.add(view)},
    removeChildView: (view: WebContentsView) => {this.children.delete(view)}}
  readonly webContents = Object.assign(new EventEmitter(), {getZoomFactor: () => 1})
  #closed = false
  constructor(_options?: unknown) {super()}
  isDestroyed() {return this.#closed}
  isVisible() {return true}
  isMinimized() {return false}
  getContentSize() {return [1280, 800]}
  destroy() {this.#closed = true}
}
export const session = {fromPath: (_path: string) => Object.assign(new EventEmitter(), {
  setPermissionRequestHandler: (_handler: unknown) => {}, setPermissionCheckHandler: (_handler: unknown) => {},
  webRequest: {onBeforeRequest: (_handler: unknown) => {}}, cookies: {flushStore: async () => {}},
})}
export const Menu = {buildFromTemplate: (_value: unknown) => ({popup: (_value: unknown) => {}})}
