import type { Connection } from '../../../shared/api.ts'
import type {Environment, Startup} from './contracts.ts'
import {destination, destinationURL, parseDestination, type Destination, type PresentationResult} from '../../../shared/destination.ts'
import { MediaType } from '../../../../utils/media-type.ts'
import {attachmentLimit, attachmentLimitMessage} from '../attachment.ts'
import {ClientLogging} from '../../../shared/logging.ts'

declare global {
  interface Window { berry?: { connection(): Promise<Connection | null>; reopen(machineId: string): Promise<Connection>
    diagnostic(line: string): Promise<boolean>
    loggingLevel: string
    chrome: {platform: string; colors(value: {background: string; foreground: string}): Promise<void>}
    view: {id: string; dedicated: boolean; destination?: Destination}
    savedConnection(): Promise<Connection | null>
    saveConnection(connection: Connection | null, identity?: {machineId: string; generation: number}): Promise<void>
    open(target: Destination): Promise<PresentationResult>
    openExternal(url: string): Promise<void>
    showFiles(): Promise<void>
    shortcut(target: Destination): Promise<PresentationResult>
    close(): Promise<void>
    notify(notice: {title: string; text: string}): Promise<boolean>
    startAtLogin?(enabled?: boolean): Promise<boolean>
    onDestination(listener: (target: Destination) => void): () => void
    onResume(listener: () => void): () => void
    onFrameFailure?(listener: (failure: {url: string; code: number; message: string}) => void): () => void
    onStartup(listener: (state: Startup) => void): () => void
    // An area of this window's page in CSS pixels, as PNG bytes at the display's scale.
    capture(area: { x: number; y: number; width: number; height: number }): Promise<Uint8Array>
    // A drag a page shown in this window hands over, in this window's coordinates,
    // with the page, the element holding dragged text and the text around it.
    onDrag?(listener: (drag: Readonly<{phase: 'start' | 'move' | 'end' | 'cancel'; x: number; y: number; text?: string; image?: string
      page?: Readonly<{url: string; title: string}>; element?: string; quote?: Readonly<{before: string; exact: string; after: string}>}>) => void): () => void
    // What a page shown in a frame of this window, named by the frame's name,
    // shows at a point of its viewport: its address, how far it is scrolled and
    // the element there.
    inspect?(frame: string, point: { x: number; y: number }): Promise<{ url: string; title: string; scrollX: number; scrollY: number; element?: string } | null>
    // An image a page shows, read by its web address through the desktop's browser.
    image(address: string): Promise<{ bytes: Uint8Array; mediaType: string }>
    browser: { present(bounds: { x: number; y: number; width: number; height: number } | null): Promise<void>; still(): Promise<Uint8Array> } } }
}

let viewId = window.berry?.view.id ?? sessionStorage.getItem('berry:view') ?? crypto.randomUUID()
if (!window.berry) sessionStorage.setItem('berry:view', viewId)
let initial: Destination | undefined, initialError: string | undefined
try {initial = window.berry?.view.destination ?? (location.pathname.startsWith('/open/') ? parseDestination(location.href, location.origin) : undefined)}
catch (error) {initialError = error instanceof Error ? error.message : 'Invalid destination link'}
// Recovery authority remains only in this document's memory, never preferences
// or machine custody. Remove it before subsequent navigation can disclose it.
let recovery: {token: string | null} | undefined
if (!window.berry && process.env.EXPO_PUBLIC_BERRY_CLOUD_ORIGIN && location.pathname === '/reset-password') {
  const token = new URL(location.href).searchParams.get('token')
  recovery = {token: token && /^[A-Za-z0-9_-]{1,512}$/.test(token) ? token : null}
  history.replaceState(null, '', '/')
}
const destinations = new Set<(target: Destination) => void>()
const diagnostics = new ClientLogging({runId: crypto.randomUUID(), level: window.berry?.loggingLevel ?? 'info', write: async line => {
  if (window.berry) {
    if (!await window.berry.diagnostic(line)) throw new Error('Desktop diagnostic admission refused')
  }
  else console.info(line.trimEnd())
}})
window.addEventListener('error', event => diagnostics.browserFailure(event))
window.addEventListener('unhandledrejection', event => diagnostics.failure(event.reason, 'unhandled'))
// A persisted document may return from the browser's back/forward cache.
window.addEventListener('pagehide', event => {if (!event.persisted) void diagnostics.close()})
let ready: Promise<void> | undefined
const machineStreams = 'berry-machine://local'
// The desktop relays streams to its own machine only. Any other machine, even
// one on this device, is reached directly: relayed, its token met the wrong
// machine and every observation of a remote connection was refused.
const ownMachines = new Set<string>()
const own = async <T extends Connection | null>(opening: Promise<T>): Promise<T> => {
  const connection = await opening
  if (connection) ownMachines.add(new URL(connection.url).origin)
  return connection
}
export const environment: Environment = {
  diagnostics,
  ...(!window.berry && process.env.EXPO_PUBLIC_BERRY_CLOUD_ORIGIN ? {browserAccount: {
    origin: process.env.EXPO_PUBLIC_BERRY_CLOUD_ORIGIN, returnOrigin: location.origin,
    ...(location.pathname === '/connect' ? {authorizationURL: location.href} : {}),
    ...(new URL(location.href).searchParams.has('error') ? {authorizationError: true as const} : {}), ...(recovery ? {recovery} : {})}} : {}),
  ready: () => ready ??= window.berry ? Promise.resolve() : new Promise<void>((resolve, reject) => {
    if (!navigator.locks) {reject(new Error('This browser cannot safely retain independent views')); return}
    const claim = () => navigator.locks.request(`berry:view:${viewId}`, {ifAvailable: true}, lock => {
      if (!lock) {viewId = crypto.randomUUID(); sessionStorage.setItem('berry:view', viewId); void claim().catch(reject); return}
      resolve()
      return new Promise<void>(release => window.addEventListener('pagehide', () => release(), {once: true}))
    })
    void claim().catch(reject)
  }),
  ...(window.berry ? { local: { connection: () => own(window.berry!.connection()), reopen: (machineId: string) => own(window.berry!.reopen(machineId)),
    onStartup: (listener: (state: Startup) => void) => window.berry!.onStartup(listener),
    // The desktop process relays these with its own sockets: a window holding
    // several streams cannot exhaust the six connections it has per host.
    stream: (url: RequestInfo | URL, init?: RequestInit) => {
      const target = new URL(String(url))
      return ownMachines.has(target.origin) ? fetch(machineStreams + target.pathname + target.search, init) : fetch(url, init)
    } } } : {}),
  request: (url, init) => fetch(url, init),
  ...(window.berry ? {notify: (notice: {title: string; text: string}) => window.berry!.notify(notice)} : {}),
  ...(window.berry?.startAtLogin ? {startAtLogin: (enabled?: boolean) => window.berry!.startAtLogin!(enabled)} : {}),
  identity: () => crypto.randomUUID(),
  presentation: {
    get viewId() {return viewId}, dedicated: window.berry?.view.dedicated ?? !!initial, initial,
    ...(initialError ? {error: initialError} : {}),
    placements: ['main', 'independent'],
    title: value => {document.title = value ? `${value} · Berry` : 'Berry'},
    open: async (value, placement) => {
      const target = destination(value)
      if (placement === 'main') { for (const listener of destinations) listener(target); return {status: 'presented', placement} }
      if (window.berry) return window.berry.open(target)
      // Reserve synchronously within the user's gesture; no credentials cross the link.
      const child = window.open('about:blank', '_blank')
      if (!child) return {status: 'interaction-required'}
      child.sessionStorage.setItem('berry:view', crypto.randomUUID())
      child.sessionStorage.removeItem('berry:connection')
      child.opener = null
      child.location.replace(destinationURL(target, location.origin))
      return {status: 'presented', placement}
    },
    onDestination: listener => {
      destinations.add(listener)
      const remove = window.berry?.onDestination(listener)
      return () => {destinations.delete(listener); remove?.()}
    },
    ...(window.berry ? {close: () => window.berry!.close()} : {}),
    ...(window.berry ? {shortcut: (target: Destination) => window.berry!.shortcut(target)} : {}),
    ...(window.berry ? {showFiles: () => window.berry!.showFiles()} : {}),
  },
  onResume: listener => {
    const visible = () => { if (document.visibilityState === 'visible') listener() }
    window.addEventListener('online', listener)
    window.addEventListener('focus', visible)
    document.addEventListener('visibilitychange', visible)
    const remove = window.berry?.onResume(listener)
    return () => {
      window.removeEventListener('online', listener)
      window.removeEventListener('focus', visible)
      document.removeEventListener('visibilitychange', visible)
      remove?.()
    }
  },
  storage: {
    keys: async () => Object.keys(localStorage).filter(key => key.startsWith('berry:')).map(key => key.slice(6)),
    read: async key => {
      const name = `berry:${key}`, current = localStorage.getItem(name)
      const marker = `/views/${viewId}`
      const offset = key.indexOf(marker)
      if (current !== null || window.berry || initial || offset < 0) return current
      // Adopt the previous single-view state once; new independent views never
      // clone its draft or pending submission. Failed writes leave the source.
      const scope = key.slice(0, offset), owner = `berry:${scope}/primary-view`
      return navigator.locks.request(owner, () => {
        const selected = localStorage.getItem(owner)
        if (selected !== null && selected !== viewId) return null
        const old = `berry:${scope}${key.slice(offset + marker.length)}`, value = localStorage.getItem(old)
        if (value !== null) localStorage.setItem(name, value)
        localStorage.setItem(owner, viewId)
        if (value !== null) localStorage.removeItem(old)
        return value
      })
    },
    write: async (key, value) => { localStorage.setItem(`berry:${key}`, value) },
  },
  connection: async () => {
    if (window.berry) return window.berry.savedConnection()
    const value = sessionStorage.getItem('berry:connection')
    return value === null ? null : JSON.parse(value) as Connection
  },
  saveConnection: async (connection, identity) => {
    if (window.berry) return window.berry.saveConnection(connection, identity)
    if (connection) sessionStorage.setItem('berry:connection', JSON.stringify(connection))
    else sessionStorage.removeItem('berry:connection')
  },
  media: async (part, api, signal) => {
    if (part.bytes > attachmentLimit) throw new Error('Attachment exceeds the 100 MiB client download limit')
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let length = 0
    for await (const bytes of api.file(part.file.$ref, signal)) {
      length += bytes.length
      if (length > part.bytes) throw new Error('Retained attachment exceeds its declared size')
      chunks.push(new Uint8Array(bytes))
    }
    signal.throwIfAborted()
    const blob = new Blob(chunks, {type: part.mediaType})
    if (blob.size !== part.bytes) throw new Error('Retained attachment size does not match its reference')
    const url = URL.createObjectURL(blob)
    return {part: {url, mediaType: part.mediaType, filename: part.filename}, release: () => URL.revokeObjectURL(url)}
  },
  download: async (part, api) => {
    const source = 'file' in part ? await environment.media(part, api, AbortSignal.timeout(300000)) : undefined
    const resolved = source?.part ?? part
    if ('file' in resolved) throw new Error('Attachment is unavailable')
    const link = document.createElement('a')
    link.href = 'raw' in resolved ? new MediaType(resolved.mediaType).dataURL(resolved.raw) : resolved.url
    link.download = part.filename ?? 'attachment'
    link.rel = 'noreferrer'
    document.body.appendChild(link); link.click(); link.remove()
    if (source) setTimeout(() => source.release(), 60000)
  },
  pickBundle: maximum => new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'; input.accept = '.bundle,.json,application/json'
    input.oncancel = () => resolve(null)
    input.onchange = () => {
      void (async () => {
        const file = input.files?.[0]
        if (!file) return resolve(null)
        if (file.size > maximum) throw new Error(`Choose a bundle smaller than ${maximum / 1024 / 1024} MiB`)
        resolve({name: file.name, bytes: new Uint8Array(await file.arrayBuffer())})
      })().catch(reject)
    }
    input.click()
  }),
  pick: maximum => new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'; input.multiple = true
    input.oncancel = () => resolve([])
    input.onchange = () => {
      void (async () => {
        const files = [...input.files ?? []]
        if (files.reduce((size, file) => size + file.size, 0) > maximum) throw new Error(attachmentLimitMessage)
        resolve(files.map(file => ({file, filename: file.name})))
      })().catch(reject)
    }
    input.click()
  }),
}
