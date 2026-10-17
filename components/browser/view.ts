import { isObject } from '../../utils/object.ts'
import { randomUUID } from 'node:crypto'
import { navigationURL } from './navigation.ts'
import type { BrowserContext, Page } from 'playwright-core'
import type { Json } from '../../machine/memory/value.ts'
import type {HostChannel} from '../../server/channel.ts'

type Tab = { id: string; page: Page; title: string }
type Invoke = (name: string, args: Json, signal: AbortSignal) => Promise<void>
type Act = (action: () => Promise<void>, signal: AbortSignal) => Promise<void>

// One view of the resource's existing pages. Frames are transient, never History.
export class BrowserView implements HostChannel {
  readonly name = 'browser'
  readonly #invoke: Invoke
  readonly #act: Act
  readonly #embedded: boolean
  readonly #listeners = new Set<(value: Json) => void>()
  #tabs: Tab[] = []
  #active: Tab | undefined
  #busy = false
  #model = false
  #callId: string | undefined
  #casting: Page | undefined
  #reconciling: Promise<void> | undefined
  #closed = false
  #frame: Json | undefined
  #viewportRevision = 0
  #castRevision = -1
  #selectNewPage = false

  constructor(invoke: Invoke, act: Act, embedded = false) { this.#invoke = invoke; this.#act = act; this.#embedded = embedded }

  get page(): Readonly<{ id: string; title: string; url: string }> | undefined {
    const tab = this.#active
    return tab ? { id: tab.id, title: tab.title, url: tab.page.url() } : undefined
  }

  async rendering(): Promise<Json> {
    const tab = this.#active
    if (!tab) throw new Error('No selected browser page')
    // A bounded read of the selected main frame, not an accessibility audit or
    // a second page registry. Never alter the author's styles to hide a defect.
    // It is what a person would see on opening the page: whether the first
    // screen shows anything, which of its resources failed and why, and which
    // still load, so a blank or broken page is caught with its reason.
    return tab.page.evaluate(() => {
      const nodes = document.querySelectorAll('[hidden]'), visible: {tag: string; id: string; display: string}[] = []
      const checked = Math.min(nodes.length, 256)
      let count = 0
      for (let index = 0; index < checked; index++) {
        const node = nodes[index]!
        if (node.getAttribute('hidden')?.toLowerCase() === 'until-found' || !node.checkVisibility()) continue
        count++
        if (visible.length < 8) visible.push({tag: node.localName, id: node.id.slice(0, 128), display: getComputedStyle(node).display})
      }
      const failed = new Map<string, string>(), loading = new Set<string>(), complete = document.readyState === 'complete'
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
      for (const entry of resources)
        if (entry.responseStatus >= 400) failed.set(entry.name, `HTTP ${entry.responseStatus}`)
      // What a visitor downloads: the page's resources by their encoded bytes.
      const sized = resources.map(entry => ({url: entry.name, bytes: entry.encodedBodySize})).filter(entry => entry.bytes > 0)
      for (const image of document.images) if (image.currentSrc && !failed.has(image.currentSrc))
        if (!image.complete) loading.add(image.currentSrc); else if (!image.naturalWidth) failed.set(image.currentSrc, 'image did not load')
      for (const video of document.querySelectorAll('video')) if (video.error) failed.set(video.currentSrc || video.src, 'video did not load')
      for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]')) if (link.href && !link.sheet && !failed.has(link.href))
        if (complete) failed.set(link.href, 'stylesheet did not load'); else loading.add(link.href)
      // The first screen shows something when a visible element in it holds
      // text of its own or loaded media.
      const shown = (node: Element) => {
        const box = node.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth
          && node.checkVisibility({opacityProperty: true, visibilityProperty: true})
      }
      const content = [...document.body?.querySelectorAll('*') ?? []].slice(0, 4000).some(node =>
        (node instanceof HTMLImageElement ? node.naturalWidth > 0 : node instanceof HTMLVideoElement ? node.readyState >= 2
          : node instanceof HTMLCanvasElement || node instanceof SVGSVGElement
            || [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && !!child.textContent?.trim())) && shown(node))
      return {first_screen: content ? 'content' : 'empty', document: document.readyState,
        weight: {bytes: sized.reduce((sum, entry) => sum + entry.bytes, 0), largest: sized.sort((a, b) => b.bytes - a.bytes).slice(0, 3)},
        failed: [...failed].slice(0, 12).map(([url, reason]) => ({url, reason})), loading: [...loading].slice(0, 8),
        checked, unchecked: nodes.length - checked, visible_hidden_count: count, visible_hidden: visible}
    })
  }

  attach(context: BrowserContext): void {
    const add = (page: Page) => {
      const tab = { id: randomUUID(), page, title: '' }
      this.#tabs.push(tab)
      if (!this.#active || this.#selectNewPage) this.#active = tab
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) void this.refresh() })
      page.on('domcontentloaded', () => { void this.refresh() })
      page.once('close', () => {
        const index = this.#tabs.indexOf(tab)
        this.#tabs = this.#tabs.filter(value => value !== tab)
        if (this.#active === tab) this.#active = this.#tabs[Math.min(index, this.#tabs.length - 1)]
        if (this.#embedded) void this.#active?.page.bringToFront().catch(() => {})
        this.#publish(); this.#reconcile()
      })
      this.#publish(); this.#reconcile()
    }
    for (const page of context.pages()) add(page)
    context.on('page', add)
    if (this.#embedded) {
      // A replacement driver attaches to already loaded guests: no new load
      // event will populate their titles. MCP initially selects the first page.
      void this.#active?.page.bringToFront().catch(() => {})
      void this.refresh()
    }
  }

  busy(value: boolean, model = false, callId?: string): void {
    this.#busy = value; this.#model = value && model
    if (value && model && callId) this.#callId = callId
    if (!value) this.#selectNewPage = false
    this.#publish()
  }

  prepare(name: string, args: Json): void {
    // MCP selects a new tab before navigating it. A navigation error must not
    // leave the human viewing a different tab from the model's selected page.
    this.#selectNewPage = name === 'browser_tabs' && isObject(args) && args.action === 'new'
  }

  async completed(name: string, args: Json, modal = false): Promise<void> {
    // These are the selected MCP tools' tab transitions. Popups do not select
    // themselves; closing the current tab selects its adjacent survivor.
    if (name === 'browser_tabs' && isObject(args)) {
      if (args.action === 'select' && typeof args.index === 'number') this.#active = this.#tabs[args.index]
    }
    if (!modal) await this.refresh()
    if (this.#embedded) await this.#active?.page.bringToFront()
    this.#reconcile()
  }

  async refresh(): Promise<void> {
    // A pending dialog can temporarily reject page evaluation. Retain the last
    // observed title instead of blanking the tab while its caller handles it.
    await Promise.all(this.#tabs.map(async tab => { tab.title = await tab.page.title().catch(() => tab.title) }))
    this.#publish()
  }

  #state(): Json {
    return { type: 'state', embedded: this.#embedded, busy: this.#busy, model: this.#model, active: this.#active?.id ?? null,
      ...(this.#callId ? {callId: this.#callId} : {}),
      tabs: this.#tabs.map(tab => ({ id: tab.id, title: tab.title, url: tab.page.url() })) }
  }
  async read(signal: AbortSignal): Promise<Json> { signal.throwIfAborted(); return this.#state() }
  #publish(): void { this.#emit(this.#state()) }
  #emit(value: Json): void {
    if (isObject(value) && value.type === 'frame') this.#frame = value
    for (const listener of this.#listeners) listener(value)
  }

  #reconcile(): void {
    if (this.#embedded) return
    if (this.#reconciling) return
    const desired = () => this.#listeners.size && !this.#closed ? this.#active?.page : undefined
    this.#reconciling = (async () => {
      while (this.#casting !== desired() || this.#casting && this.#castRevision !== this.#viewportRevision) {
        const previous = this.#casting
        this.#frame = undefined
        this.#casting = undefined
        if (previous) await previous.screencast.stop().catch(() => {})
        const page = desired(), tab = this.#active
        if (!page || !tab || page.isClosed()) break
        this.#casting = page
        this.#castRevision = this.#viewportRevision
        try {
          await page.screencast.start({ quality: 85, size: { width: 1920, height: 1440 }, fps: 20,
            onFrame: ({ data, viewportWidth, viewportHeight }) => {
              if (this.#active !== tab || data.length > 1_400_000) return
              this.#emit({ type: 'frame', pageId: tab.id, width: viewportWidth, height: viewportHeight, data: data.toString('base64') })
            },
          })
        } catch {
          if (!page.isClosed()) this.#emit({ type: 'error', message: 'Browser view could not start. Reopen the dock to reconnect.' })
          break
        }
      }
    })().finally(() => { this.#reconciling = undefined })
  }

  async *subscribe(signal: AbortSignal): AsyncGenerator<Json> {
    signal.throwIfAborted()
    if (this.#closed || this.#listeners.size >= 4) throw new Error('Browser view is unavailable')
    let state: Json | undefined = this.#state(), frame = this.#frame, wake: (() => void) | undefined
    const listener = (value: Json) => {
      if (isObject(value) && value.type === 'frame') frame = value
      else state = value
      wake?.()
    }
    const abort = () => wake?.()
    signal.addEventListener('abort', abort, { once: true })
    this.#listeners.add(listener)
    this.#reconcile()
    try {
      while (!signal.aborted && !this.#closed) {
        // A slow observer retains only the latest state and latest frame.
        if (state !== undefined) { const next = state; state = undefined; yield next }
        else if (frame !== undefined) { const next = frame; frame = undefined; yield next }
        else await new Promise<void>(resolve => { wake = resolve })
      }
    } finally {
      signal.removeEventListener('abort', abort)
      this.#listeners.delete(listener)
      this.#reconcile()
    }
  }

  async send(value: Json, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    if (this.#closed || !isObject(value)) throw new Error('Invalid browser input')
    const { action } = value
    const fields: Record<string, readonly string[]> = {
      navigate: ['url'], new: [], select: ['pageId'], close: ['pageId'], back: ['pageId'], forward: ['pageId'], reload: ['pageId'],
      resize: ['pageId', 'width', 'height'], click: ['pageId', 'x', 'y', 'width', 'height', 'button', 'count'],
      wheel: ['pageId', 'x', 'y', 'width', 'height', 'deltaX', 'deltaY'], key: ['pageId', 'key'], text: ['pageId', 'text'],
    }
    if (typeof action !== 'string' || !Object.hasOwn(fields, action)
      || Object.keys(value).some(key => key !== 'action' && !fields[action]!.includes(key))) throw new Error('Invalid browser action')
    if (this.#embedded && ['resize', 'click', 'wheel', 'key', 'text'].includes(action)) {
      throw new Error('Embedded browser input belongs to its native view')
    }
    // Hiding the observer does not cancel an accepted human action. Its own
    // deadline still bounds it, and closing the browser stops it.
    const commandSignal = AbortSignal.timeout(30000)
    const invoke = (name: string, args: Json) => this.#invoke(name, args, commandSignal)
    if (action === 'navigate') {
      if (typeof value.url !== 'string' || value.url.length > 4096) throw new Error('Invalid browser URL')
      await invoke('browser_navigate', { url: navigationURL(value.url) })
    } else if (action === 'new') await invoke('browser_tabs', { action: 'new' })
    else {
      const index = this.#tabs.findIndex(tab => tab.id === value.pageId)
      const tab = this.#tabs[index]
      if (!tab) throw new Error('Browser tab is no longer open')
      if (action === 'select' || action === 'close') await invoke('browser_tabs', { action, index })
      else {
        if (tab !== this.#active) throw new Error('Browser tab changed; use the current view')
        const page = tab.page
        const number = (key: string, min: number, max: number) => {
          const n = value[key]
          if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error('Invalid browser coordinates')
          return n
        }
        let operation: () => Promise<void>
        if (action === 'back' || action === 'forward' || action === 'reload') {
          operation = async () => {
            const options = { timeout: 10000, waitUntil: 'domcontentloaded' as const }
            if (action === 'back') await page.goBack(options)
            else if (action === 'forward') await page.goForward(options)
            else await page.reload(options)
          }
        } else if (action === 'resize') {
          const width = Math.round(number('width', 320, 1920)), height = Math.round(number('height', 240, 1440))
          operation = async () => {
            await page.setViewportSize({ width, height })
            this.#viewportRevision++
            this.#reconcile()
          }
        } else if (action === 'click' || action === 'wheel') {
          const viewport = page.viewportSize()
          if (!viewport || value.width !== viewport.width || value.height !== viewport.height) throw new Error('Browser viewport changed; wait for a new frame')
          const x = number('x', 0, viewport.width), y = number('y', 0, viewport.height)
          if (action === 'click') {
            const button = value.button
            if (button !== 'left' && button !== 'middle' && button !== 'right') throw new Error('Invalid mouse button')
            const clickCount = number('count', 1, 3)
            if (!Number.isInteger(clickCount)) throw new Error('Invalid click count')
            // DOM click detail describes this event, not a request to emit N
            // clicks. Playwright mouse.click({clickCount: N}) emits N pairs.
            operation = async () => {
              await page.mouse.move(x, y)
              await page.mouse.down({ button, clickCount })
              await page.mouse.up({ button, clickCount })
            }
          } else {
            const dx = number('deltaX', -2000, 2000), dy = number('deltaY', -2000, 2000)
            operation = async () => { await page.mouse.move(x, y); await page.mouse.wheel(dx, dy) }
          }
        } else if (action === 'key') {
          if (typeof value.key !== 'string' || value.key.length > 80) throw new Error('Invalid browser key')
          const key = value.key
          operation = () => page.keyboard.press(key)
        } else if (action === 'text') {
          if (typeof value.text !== 'string' || value.text.length > 16384) throw new Error('Browser text exceeds the input limit')
          const text = value.text
          operation = () => page.keyboard.insertText(text)
        } else throw new Error('Invalid browser action')
        await this.#act(operation, commandSignal)
        await this.refresh()
      }
    }
    return this.#state()
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#publish()
    this.#reconcile()
    await this.#reconciling
  }
}
