import type { Connection } from '../../../shared/api.ts'
import type {Environment, Startup} from './contracts.ts'
import {destination, destinationURL, parseDestination, type Destination, type PresentationResult} from '../../../shared/destination.ts'
import type { Part } from '../../../../machine/ports/content.ts'
import { MediaType } from '../../../../utils/media-type.ts'

declare global {
  interface Window { berry?: { connection(): Promise<Connection | null>; reopen(machineId: string): Promise<Connection>
    view: {id: string; dedicated: boolean; destination?: Destination}
    savedConnection(): Promise<Connection | null>
    saveConnection(connection: Connection | null, identity?: {machineId: string; generation: number}): Promise<void>
    open(target: Destination): Promise<PresentationResult>
    shortcut(target: Destination): Promise<PresentationResult>
    close(): Promise<void>
    notify(notice: {title: string; text: string}): Promise<boolean>
    onDestination(listener: (target: Destination) => void): () => void
    onResume(listener: () => void): () => void
    onFrameFailure?(listener: (failure: {url: string; code: number; message: string}) => void): () => void
    onStartup(listener: (state: Startup) => void): () => void
    browser: { present(bounds: { x: number; y: number; width: number; height: number } | null): Promise<void> } } }
}

const MAXIMUM = 3 * 1024 * 1024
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
let ready: Promise<void> | undefined
export const environment: Environment = {
  ...(!window.berry && process.env.EXPO_PUBLIC_BERRY_CLOUD_ORIGIN ? {browserAccount: {
    origin: process.env.EXPO_PUBLIC_BERRY_CLOUD_ORIGIN, returnOrigin: location.origin, ...(recovery ? {recovery} : {})}} : {}),
  ready: () => ready ??= window.berry ? Promise.resolve() : new Promise<void>((resolve, reject) => {
    if (!navigator.locks) {reject(new Error('This browser cannot safely retain independent views')); return}
    const claim = () => navigator.locks.request(`berry:view:${viewId}`, {ifAvailable: true}, lock => {
      if (!lock) {viewId = crypto.randomUUID(); sessionStorage.setItem('berry:view', viewId); void claim().catch(reject); return}
      resolve()
      return new Promise<void>(release => window.addEventListener('pagehide', () => release(), {once: true}))
    })
    void claim().catch(reject)
  }),
  ...(window.berry ? { local: { connection: () => window.berry!.connection(), reopen: (machineId: string) => window.berry!.reopen(machineId),
    onStartup: (listener: (state: Startup) => void) => window.berry!.onStartup(listener) } } : {}),
  request: (url, init) => fetch(url, init),
  ...(window.berry ? {notify: (notice: {title: string; text: string}) => window.berry!.notify(notice)} : {}),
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
    share: async target => { await navigator.clipboard.writeText(destinationURL(target, window.berry ? undefined : location.origin)) },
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
  download: async part => {
    const link = document.createElement('a')
    link.href = 'raw' in part ? new MediaType(part.mediaType).dataURL(part.raw) : part.url
    link.download = part.filename ?? 'attachment'
    link.rel = 'noreferrer'
    document.body.appendChild(link); link.click(); link.remove()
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
  pick: () => new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'; input.multiple = true
    input.oncancel = () => resolve([])
    input.onchange = () => {
      void (async () => {
        const files = [...input.files ?? []]
        if (files.reduce((size, file) => size + file.size, 0) > MAXIMUM) throw new Error('Choose attachments totaling less than 3 MiB')
        const parts: Part[] = []
        for (const file of files) {
          const raw = await new Promise<string>((done, fail) => {
            const reader = new FileReader()
            reader.onerror = () => fail(new Error('Could not read the selected file'))
            reader.onload = () => done(String(reader.result).split(',')[1]!)
            reader.readAsDataURL(file)
          })
          parts.push({ mediaType: file.type.toLowerCase() || 'application/octet-stream', raw, filename: file.name })
        }
        resolve(parts)
      })().catch(reject)
    }
    input.click()
  }),
}
