import type { Connection } from '../../../shared/api.ts'
import type { Storage } from '../conversation.ts'
import type { Part } from '../../../../machine/ports/content.ts'
import { MediaType } from '../../../../utils/media-type.ts'

export type Startup = Readonly<{ status: string; phase: string; startedAt?: number }>

export interface Environment {
  request: typeof fetch
  identity(): string
  storage: Storage
  connection(): Promise<Connection | null>
  saveConnection(connection: Connection | null): Promise<void>
  onResume(listener: () => void): () => void
  pick(): Promise<readonly Part[]>
  download(part: Exclude<Part, { text: string }>): Promise<void>
  local?: Readonly<{ connection(): Promise<Connection | null>; configure(key: string): Promise<Connection>
    onStartup(listener: (state: Startup) => void): () => void }>
}

declare global {
  interface Window { berry?: { connection(): Promise<Connection | null>; configure(key: string): Promise<Connection>
    onResume(listener: () => void): () => void
    onStartup(listener: (state: Startup) => void): () => void
    browser: { present(bounds: { x: number; y: number; width: number; height: number } | null): Promise<void> } } }
}

const MAXIMUM = 3 * 1024 * 1024
export const environment: Environment = {
  ...(window.berry ? { local: { connection: () => window.berry!.connection(), configure: (key: string) => window.berry!.configure(key),
    onStartup: (listener: (state: Startup) => void) => window.berry!.onStartup(listener) } } : {}),
  request: (url, init) => fetch(url, init),
  identity: () => crypto.randomUUID(),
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
    read: async key => localStorage.getItem(`berry:${key}`),
    write: async (key, value) => { localStorage.setItem(`berry:${key}`, value) },
  },
  connection: async () => {
    const value = sessionStorage.getItem('berry:connection')
    return value === null ? null : JSON.parse(value) as Connection
  },
  saveConnection: async connection => {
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
