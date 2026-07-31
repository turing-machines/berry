import Constants from 'expo-constants'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dimensions } from 'react-native'

import { catalogText } from './catalog'

export type Block = {
  hash: string
  type: 'user' | 'assistant' | 'call' | 'result' | 'mount' | 'ref' | 'data'
  payload: any
  parents: string[]
  by: string
}

export type Tool = { name: string; description: string; kind: 'code' | 'prompt' }

/** The port: where this machine's tape is exposed. */
function endpoint(): string {
  const override = process.env.EXPO_PUBLIC_BERRY_URL
  if (override) return override

  // On web, the page is already served from the machine's host.
  const location = (globalThis as any).location
  if (location?.hostname) return `ws://${location.hostname}:7777`

  const hostUri =
    (Constants.expoConfig as any)?.hostUri ?? (Constants as any).expoGoConfig?.debuggerHost ?? ''
  const host = String(hostUri).split(':')[0] || 'localhost'
  return `ws://${host}:7777`
}

export const http = () => endpoint().replace(/^ws/, 'http')

export function useMachine() {
  /**
   * The tape as this display holds it: blocks keyed by tape index, so pages
   * loaded backwards, live appends, and single blocks fetched by hash all
   * fall into their places regardless of arrival order.
   */
  const [entries, setEntries] = useState<Map<number, Block>>(new Map())
  /** Start of the contiguous stretch that ends at the tip — the paging cursor. */
  const [oldest, setOldest] = useState(0)
  const [exhausted, setExhausted] = useState(true)
  const [tools, setTools] = useState<Tool[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [model, setModel] = useState('')
  const [connected, setConnected] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ws = useRef<WebSocket | null>(null)
  /** The last catalog this display announced; re-announce only on change. */
  const announced = useRef('')

  const add = useCallback((pairs: Array<[number, Block]>) => {
    if (!pairs.length) return
    setEntries((prev) => {
      const next = new Map(prev)
      for (const [i, b] of pairs) next.set(i, b)
      return next
    })
  }, [])

  useEffect(() => {
    let closed = false
    let retry: ReturnType<typeof setTimeout>

    const connect = () => {
      if (closed) return
      const socket = new WebSocket(endpoint())
      ws.current = socket

      socket.onopen = () => {
        setConnected(true)
        setError(null)
        // Announce what this display is and renders — the catalog's single
        // source is the renderer (surface.tsx); the port only publishes it.
        // A terminal attaching announces nothing and teaches nothing.
        announced.current = catalogText()
        socket.send(JSON.stringify({ type: 'display', kind: 'web', catalog: announced.current }))
      }

      socket.onmessage = (event) => {
        const msg = JSON.parse(String(event.data))
        if (msg.type === 'state') {
          setModel(msg.model)
          setTools(msg.tools)
          setNames(msg.names ?? {})
          if (msg.history) {
            const start = Number(msg.historyStart ?? 0)
            setEntries(new Map(msg.history.map((b: Block, k: number) => [start + k, b])))
            setOldest(start)
            setExhausted(start === 0)
          }
        } else if (msg.type === 'block' && typeof msg.i === 'number') {
          setEntries((prev) => {
            if (prev.has(msg.i)) return prev
            const next = new Map(prev)
            next.set(msg.i, msg.block)
            return next
          })
          if (msg.block.type === 'ref')
            setNames((prev) => ({
              ...prev,
              [String(msg.block.payload?.name)]: String(msg.block.payload?.at),
            }))
        } else if (msg.type === 'busy') setBusy(true)
        else if (msg.type === 'idle') setBusy(false)
        else if (msg.type === 'error') setError(msg.message)
      }

      socket.onclose = () => {
        setConnected(false)
        setBusy(false)
        if (!closed) retry = setTimeout(connect, 1500)
      }
      socket.onerror = () => socket.close()
    }

    connect()
    return () => {
      closed = true
      clearTimeout(retry)
      ws.current?.close()
    }
  }, [])

  // The viewport is part of the announcement: when it crosses a bucket, the
  // display re-announces, and the machine composes for the screen it has.
  // Debounced, bucketed, change-gated — a window drag writes no tape.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const sub = Dimensions.addEventListener('change', () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const text = catalogText()
        const socket = ws.current
        if (text === announced.current || !socket || socket.readyState !== WebSocket.OPEN) return
        announced.current = text
        socket.send(JSON.stringify({ type: 'display', kind: 'web', catalog: text }))
      }, 800)
    })
    return () => {
      clearTimeout(timer)
      sub?.remove()
    }
  }, [])

  const say = useCallback((text: string) => {
    const socket = ws.current
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({ type: 'say', text }))
  }, [])

  const blocks = useMemo(
    () =>
      [...entries.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, b]) => b),
    [entries],
  )
  const byHash = useMemo(() => new Map(blocks.map((b) => [b.hash, b])), [blocks])

  // Older history, one page per call, anchored at the contiguous stretch —
  // the reader scrolls, the tape unrolls, the position never jumps.
  const loading = useRef(false)
  const cursor = useRef({ oldest, entries })
  cursor.current = { oldest, entries }
  const loadOlder = useCallback(async () => {
    const { oldest: at, entries: held } = cursor.current
    const anchor = held.get(at)
    if (loading.current || at === 0 || !anchor) return
    loading.current = true
    try {
      const r = await fetch(`${http()}/blocks?before=${anchor.hash}&n=200`)
      if (!r.ok) return
      const { blocks: page, start, done } = await r.json()
      add((page as Block[]).map((b, k) => [start + k, b]))
      setOldest(start)
      if (done) setExhausted(true)
    } catch {
      /* the machine will still be there on the next scroll */
    } finally {
      loading.current = false
    }
  }, [add])

  // Backfill stitches BRANCHES, not history: the parent of an agent-owned
  // block (or of a branch seed) is fetched by hash so a clipped line finds
  // its call site and no screen is ever "lost". The main line's own past is
  // deliberately excluded — that is what paging is for; without this rule
  // the cascade would crawl the whole tape back to genesis.
  const MAIN_OWNERS = useMemo(() => new Set(['user', 'berry', 'boot', 'kernel']), [])
  const unreachable = useRef(new Set<string>())
  const inflight = useRef(new Set<string>())
  useEffect(() => {
    const missing: string[] = []
    for (const b of blocks) {
      if (MAIN_OWNERS.has(b.by) && !(b.type === 'user' && b.by !== 'user')) continue
      const p = b.parents[0]
      if (p && !byHash.has(p) && !unreachable.current.has(p) && !inflight.current.has(p))
        missing.push(p)
      if (missing.length >= 24) break
    }
    for (const hash of missing) {
      inflight.current.add(hash)
      fetch(`${http()}/block/${hash}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((v) => {
          if (v?.block?.hash && typeof v.i === 'number') add([[v.i, v.block]])
          else unreachable.current.add(hash)
        })
        .catch(() => unreachable.current.add(hash))
        .finally(() => inflight.current.delete(hash))
    }
  }, [blocks, byHash, add, MAIN_OWNERS])

  // Any block by hash, on demand — the viewer walks parents beyond the
  // loaded stretch. Lands in the same indexed map as everything else.
  const fetchBlock = useCallback(
    (hash: string) => {
      if (byHash.has(hash) || inflight.current.has(hash) || unreachable.current.has(hash)) return
      inflight.current.add(hash)
      fetch(`${http()}/block/${hash}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((v) => {
          if (v?.block?.hash && typeof v.i === 'number') add([[v.i, v.block]])
          else unreachable.current.add(hash)
        })
        .catch(() => unreachable.current.add(hash))
        .finally(() => inflight.current.delete(hash))
    },
    [byHash, add],
  )

  // The screen: the block the "screen" name points at (docs/screen.md).
  const screenHash = names['screen']
  const screen = screenHash ? (byHash.get(screenHash) ?? null) : null
  useEffect(() => {
    if (!screenHash || screen || inflight.current.has(screenHash)) return
    inflight.current.add(screenHash)
    fetch(`${http()}/block/${screenHash}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((v) => v?.block?.hash && typeof v.i === 'number' && add([[v.i, v.block]]))
      .catch(() => {})
      .finally(() => inflight.current.delete(screenHash))
  }, [screenHash, screen, add])

  return {
    blocks,
    tools,
    names,
    model,
    connected,
    busy,
    error,
    say,
    screen,
    loadOlder,
    exhausted,
    fetchBlock,
    endpoint: endpoint(),
  }
}
