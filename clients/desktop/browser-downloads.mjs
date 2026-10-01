import {randomUUID} from 'node:crypto'
import {isAbsolute, join, parse} from 'node:path'

// Electron partitions are not Chromium's creatable browser contexts. Translate
// only the download contract for our guest session, never a global CDP command.
export class BrowserDownloads {
  #policy
  #active = new Map()
  #send
  #owner
  #dispose

  constructor(session, send, owner) {
    this.#send = send
    this.#owner = owner
    const listener = (event, item, page) => this.#start(event, item, page)
    session.on('will-download', listener)
    this.#dispose = () => session.removeListener('will-download', listener)
  }

  configure(params) {
    if (params.browserContextId !== undefined || params.behavior !== 'allowAndName'
      || params.eventsEnabled !== true || typeof params.downloadPath !== 'string' || !isAbsolute(params.downloadPath)
      || Object.keys(params).some(key => !['browserContextId', 'behavior', 'eventsEnabled', 'downloadPath'].includes(key))) {
      throw new Error('Only managed downloads in the guest context are supported')
    }
    if (this.#policy?.path === params.downloadPath) return
    if (this.#active.size) throw new Error('Cannot change storage while guest downloads are active')
    this.#policy = {path: params.downloadPath}
  }

  cancel(params) {
    if (params.browserContextId !== undefined || typeof params.guid !== 'string'
      || Object.keys(params).some(key => !['browserContextId', 'guid'].includes(key))) {
      throw new Error('Only guest downloads may be cancelled')
    }
    this.#active.get(params.guid)?.cancel()
  }

  disconnect() {
    this.#policy = undefined
    for (const item of this.#active.values()) item.cancel()
  }

  close() {
    this.disconnect()
    this.#dispose()
  }

  #start(event, item, page) {
    const owner = this.#owner(page)
    const policy = this.#policy
    if (!policy || !owner) {event.preventDefault(); return}
    const guid = randomUUID(), path = join(policy.path, guid)
    // Must be synchronous in will-download: otherwise Electron opens Save As.
    // The page's suggested filename never determines the destination path.
    item.setSavePath(path)
    this.#active.set(guid, item)
    // MCP saves suggested names into its output directory without collision
    // checks. Give each transfer an independent name, including across reconnect.
    const filename = parse(item.getFilename())
    const start = {guid, url: item.getURL(), suggestedFilename: `${filename.name.slice(0, 120)}-${guid}${filename.ext.slice(0, 32)}`}
    const update = state => {
      const progress = {guid, totalBytes: item.getTotalBytes(), receivedBytes: item.getReceivedBytes(), state,
        ...(state === 'completed' ? {filePath: path} : {})}
      if (this.#policy === policy) this.#send({method: 'Browser.downloadProgress', params: progress})
    }
    item.on('updated', (_event, state) => {
      if (state === 'interrupted') item.cancel()
      else update('inProgress')
    })
    item.once('done', (_event, state) => {
      update(state === 'completed' ? 'completed' : 'canceled')
      this.#active.delete(guid)
    })
    // DownloadItem identifies the owning WebContents, not the initiating frame.
    // Use its observed main frame to associate the download with the owning tab.
    this.#send({method: 'Browser.downloadWillBegin', params: {...start, frameId: owner.frameId}})
  }
}
