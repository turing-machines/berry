import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native'

import type { Block } from './machine'
import type { Screens } from './screens'
import { Feed, type FeedHandle } from './feed'
import { http } from './net'
import { TapeGraph, type TapeGraphHandle } from './tape-graph'
import { TYPE, laneColor, oneLine, summary } from './tape-glyphs'
import { C, mono } from './theme'

/**
 * The tape viewer: the machine's own git log, in two projections of one
 * tape — the list (typed rows with a narrow lane rail) and the graph (the
 * same DAG as a pannable, zoomable map with real parent arrows). Monospace
 * hashes that copy and navigate, a detail drawer that keeps the view in
 * place, and parent/child links both ways — the tape has real parents, so
 * it can do what content-addressed explorers cannot. Typed summaries
 * first, raw payload one press away.
 */

const copy = (text: string) => {
  const c = (globalThis as any).navigator?.clipboard
  c?.writeText?.(text)
}

export function TapeView({
  blocks,
  byHash,
  names,
  screens,
  exhausted,
  loadOlder,
  fetchBlock,
  wide,
}: {
  blocks: Block[]
  byHash: Map<string, Block>
  names: Record<string, string>
  screens: Screens
  exhausted: boolean
  loadOlder: () => void
  fetchBlock: (hash: string) => void
  wide: boolean
}) {
  const [selected, setSelected] = useState<string | null>(null)
  const [types, setTypes] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'list' | 'graph'>('list')
  const [full, setFull] = useState(false)
  const feed = useRef<FeedHandle>(null)
  const graph = useRef<TapeGraphHandle>(null)
  const shell = useRef<View>(null)

  // The drawer rides behind a draggable separator — the same split gesture
  // the chat's two panes use — remembered as its own fraction of the window.
  const winW = useWindowDimensions().width
  const [ratio, setRatio] = useState(() => {
    const v = Number((globalThis as any).localStorage?.getItem('berry.tape.split'))
    return Number.isFinite(v) && v >= 0.2 && v <= 0.8 ? v : 0.35
  })
  const [dragging, setDragging] = useState(false)
  const sideWidth = Math.round(winW * ratio)
  const startW = useRef(0)
  const widthRef = useRef(sideWidth)
  widthRef.current = sideWidth
  const ratioRef = useRef(ratio)
  ratioRef.current = ratio
  const sep = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 2,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          startW.current = widthRef.current
          setDragging(true)
        },
        onPanResponderMove: (_e, g) =>
          setRatio(Math.min(Math.max((startW.current - g.dx) / winW, 0.2), 0.8)),
        onPanResponderRelease: () => {
          setDragging(false)
          ;(globalThis as any).localStorage?.setItem('berry.tape.split', String(ratioRef.current))
        },
        onPanResponderTerminate: () => setDragging(false),
      }),
    [winW],
  )

  // Fullscreen is the graph alone — the filter bar and the docked drawer
  // step aside; on the web the browser itself goes fullscreen with it,
  // and Esc (the browser's own exit) folds the view back.
  useEffect(() => {
    if (Platform.OS !== 'web') return
    const doc = document as any
    try {
      if (full && !doc.fullscreenElement)
        (shell.current as any)?.requestFullscreen?.()?.catch?.(() => {})
      else if (!full && doc.fullscreenElement) doc.exitFullscreen?.()
    } catch {}
  }, [full])
  useEffect(() => {
    if (Platform.OS !== 'web') return
    const onChange = () => {
      if (!(document as any).fullscreenElement) setFull(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // Which line each block lives on, and how deep — the lane rail.
  const lane = useMemo(() => {
    const home = new Map<string, { depth: number; color: string }>()
    const depthOf = new Map<string, number>()
    for (const [id, scr] of screens.all) {
      let d = 1
      for (let p = scr; p && p.parent !== 'main'; p = screens.all.get(p.parent)!) d++
      depthOf.set(id, d)
    }
    for (const [id, rows] of screens.rows) {
      if (id === 'main') continue
      for (const b of rows)
        home.set(b.hash, { depth: depthOf.get(id) ?? 1, color: laneColor(id) })
    }
    return home
  }, [screens])

  // Names pointing at each block — refs render as chips on their target row.
  const refsAt = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const [name, at] of Object.entries(names)) {
      if (!m.has(at)) m.set(at, [])
      m.get(at)!.push(name)
    }
    return m
  }, [names])

  const children = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const b of blocks)
      for (const p of b.parents) {
        if (!m.has(p)) m.set(p, [])
        m.get(p)!.push(b.hash)
      }
    return m
  }, [blocks])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (types.size === 0 && !q) return blocks
    return blocks.filter((b) => {
      if (types.size > 0 && !types.has(b.type)) return false
      if (!q) return true
      return (
        b.hash.startsWith(q) ||
        b.by.toLowerCase().includes(q) ||
        oneLine(b.payload, 400).toLowerCase().includes(q)
      )
    })
  }, [blocks, types, query])
  const live = types.size === 0 && !query.trim()

  // The graph never removes a filtered-out block — structure would tear.
  // A filter lights the matches and dims the rest instead.
  const matched = useMemo(
    () => (live ? null : new Set(filtered.map((b) => b.hash))),
    [live, filtered],
  )

  const jump = useCallback(
    (hash: string) => {
      setSelected(hash)
      const b = byHash.get(hash)
      if (!b) return fetchBlock(hash)
      if (view === 'graph') return graph.current?.centerOn(hash)
      const i = filtered.indexOf(b)
      if (i >= 0) feed.current?.scrollToIndex(i)
    },
    [byHash, filtered, fetchBlock, view],
  )

  const sel = selected ? byHash.get(selected) : undefined

  const drawer = (extra?: object) => sel && (
    <ScrollView style={[s.drawer, extra]} contentContainerStyle={s.drawerPad}>
      <View style={s.rowLine}>
        <Text style={[s.mark, { color: TYPE[sel.type]?.color }]}>{TYPE[sel.type]?.mark}</Text>
        <Text style={s.dTitle}>{sel.type}</Text>
        <Text style={s.dOwner}>by {sel.by}</Text>
        <View style={s.flex} />
        <Pressable onPress={() => setSelected(null)} hitSlop={8}>
          <Text style={s.close}>✕</Text>
        </Pressable>
      </View>
      <Pressable onPress={() => copy(sel.hash)}>
        <Text style={s.hashFull}>{sel.hash} ⧉</Text>
      </Pressable>
      {/* The operator's hard reset: rewind the machine to this block. The
          server refuses unless quiescent; on success it re-snapshots every
          display — this list rebuilds itself from the fresh state. */}
      <Pressable
        onPress={() => {
          const ok = (globalThis as any).confirm?.(
            `Reset the machine to ${sel.hash.slice(0, 12)}?\n\nEvery block, name and blob after it is discarded — like git reset --hard.`,
          )
          if (!ok) return
          void fetch(`${http()}/reset`, { method: 'POST', body: JSON.stringify({ at: sel.hash }) })
            .then(async (r) => {
              if (r.ok) {
                setSelected(null)
                return
              }
              const e = await r.json().catch(() => ({} as any))
              ;(globalThis as any).alert?.(e.error ?? `reset failed (${r.status})`)
            })
            .catch(() => (globalThis as any).alert?.('reset failed — no connection'))
        }}
      >
        <Text style={s.reset}>⟲ reset the machine to this block</Text>
      </Pressable>
      {(refsAt.get(sel.hash) ?? []).map((n) => (
        <Text key={n} style={s.refChipBig}>{`⊗ ${n}`}</Text>
      ))}

      <Text style={s.section}>payload</Text>
      <Pressable onPress={() => copy(String(typeof sel.payload === 'string' ? sel.payload : JSON.stringify(sel.payload, null, 2)))}>
        <Text style={s.payload}>
          {(typeof sel.payload === 'string'
            ? sel.payload
            : JSON.stringify(sel.payload, null, 2)
          ).slice(0, 6000)}
        </Text>
      </Pressable>

      <Text style={s.section}>parents</Text>
      {sel.parents.length === 0 && <Text style={s.dim}>(genesis — none)</Text>}
      {sel.parents.map((p, k) => {
        const pb = byHash.get(p)
        return (
          <Pressable key={p} onPress={() => jump(p)}>
            <Text style={s.link}>
              {p.slice(0, 8)} {k === 0 ? '· line' : '· merged'}
              {pb ? `  ${pb.type}: ${summary(pb).slice(0, 40)}` : '  (press to load)'}
            </Text>
          </Pressable>
        )
      })}

      <Text style={s.section}>children</Text>
      {(children.get(sel.hash) ?? []).map((c) => {
        const cb = byHash.get(c)!
        return (
          <Pressable key={c} onPress={() => jump(c)}>
            <Text style={s.link}>{`${c.slice(0, 8)}  ${cb.type}: ${summary(cb).slice(0, 40)}`}</Text>
          </Pressable>
        )
      })}
      {(children.get(sel.hash) ?? []).length === 0 && <Text style={s.dim}>(tip — none yet)</Text>}
    </ScrollView>
  )

  return (
    <View style={s.root} ref={shell}>
      {!(view === 'graph' && full) && (
      <View style={s.bar}>
        <View style={s.seg}>
          {(['list', 'graph'] as const).map((m) => (
            <Pressable
              key={m}
              onPress={() => {
                setView(m)
                if (m === 'list') setFull(false)
              }}
              style={[s.segBtn, view === m && s.segOn]}
            >
              <Text style={[s.segText, view === m && s.segTextOn]}>{m}</Text>
            </Pressable>
          ))}
        </View>
        {Object.keys(TYPE).map((t) => (
          <Pressable
            key={t}
            onPress={() =>
              setTypes((prev) => {
                const next = new Set(prev)
                next.has(t) ? next.delete(t) : next.add(t)
                return next
              })
            }
            style={[s.chip, types.has(t) && s.chipOn]}
          >
            <Text style={[s.chipText, { color: TYPE[t]!.color }]}>{`${TYPE[t]!.mark} ${t}`}</Text>
          </Pressable>
        ))}
        <TextInput
          style={s.search}
          value={query}
          onChangeText={setQuery}
          placeholder="search hash, owner, payload"
          placeholderTextColor={C.dim}
        />
      </View>
      )}

      <View style={s.split}>
        {view === 'graph' ? (
          <View style={s.flex}>
            <TapeGraph
              ref={graph}
              blocks={blocks}
              screens={screens}
              selected={selected}
              onSelect={setSelected}
              refsAt={refsAt}
              matched={matched}
              exhausted={exhausted}
              loadOlder={loadOlder}
              full={full}
              onToggleFull={() => setFull((f) => !f)}
            />
            {full && wide && sel && <View style={s.drawerCard}>{drawer(s.drawerFill)}</View>}
          </View>
        ) : (
        <Feed
          ref={feed}
          data={filtered}
          keyExtractor={(b: Block) => b.hash}
          renderItem={({ item: b }) => {
            const l = lane.get(b.hash)
            const t = TYPE[b.type] ?? { mark: '?', color: C.dim }
            return (
              <Pressable
                onPress={() => setSelected(b.hash === selected ? null : b.hash)}
                style={[s.row, selected === b.hash && s.rowOn]}
              >
                <View
                  style={[
                    s.rail,
                    l ? { backgroundColor: l.color, marginLeft: l.depth * 8 } : null,
                  ]}
                />
                <Text style={[s.mark, { color: t.color }]}>{t.mark}</Text>
                <Text style={s.hash}>{b.hash.slice(0, 8)}</Text>
                <Text style={s.owner} numberOfLines={1}>{b.by}</Text>
                <Text style={s.sum} numberOfLines={1}>{summary(b)}</Text>
                {(refsAt.get(b.hash) ?? []).map((n) => (
                  <Text key={n} style={s.refChip} numberOfLines={1}>{n}</Text>
                ))}
              </Pressable>
            )
          }}
          header={
            <Text style={s.older}>{exhausted ? '— genesis —' : live ? '· · ·' : `filtered: ${filtered.length} of ${blocks.length} loaded`}</Text>
          }
          onOlder={() => live && loadOlder()}
          follow={live}
        />
        )}
        {wide && !(view === 'graph' && full) && sel && (
          <>
            <View style={s.handle} {...sep.panHandlers}>
              <View style={s.handleBar} />
            </View>
            {drawer({ width: sideWidth, borderLeftWidth: 0 })}
          </>
        )}
      </View>

      {!wide && sel && <View style={s.overlay}>{drawer(s.drawerFill)}</View>}

      {dragging && <View style={s.shield} />}
    </View>
  )
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  flex: { flex: 1 },
  split: { flex: 1, flexDirection: 'row' },

  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: C.border,
  },
  chip: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  chipOn: { borderColor: C.accent, backgroundColor: C.userBg },
  chipText: { fontSize: 11.5, fontFamily: mono },

  // The projection switch: an Apple segmented control — a quiet track,
  // the active segment raised on a soft shadow.
  seg: {
    flexDirection: 'row',
    backgroundColor: C.surface,
    borderRadius: 8,
    padding: 2,
    gap: 2,
  },
  segBtn: { borderRadius: 6, paddingHorizontal: 10, paddingVertical: 3 },
  segOn: {
    backgroundColor: C.bg,
    shadowColor: '#12161c',
    shadowOpacity: 0.1,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  segText: { color: C.dim, fontSize: 11.5, fontFamily: mono },
  segTextOn: { color: C.text, fontWeight: '600' },
  search: {
    flex: 1,
    minWidth: 160,
    color: C.text,
    fontSize: 12.5,
    fontFamily: mono,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },

  older: { color: C.dim, fontSize: 11, textAlign: 'center', paddingVertical: 6 },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: C.border,
  },
  rowOn: { backgroundColor: C.userBg },
  rowLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rail: { width: 3, alignSelf: 'stretch', borderRadius: 2 },
  mark: { fontSize: 12, fontFamily: mono, width: 14, textAlign: 'center' },
  hash: { color: C.dim, fontSize: 11.5, fontFamily: mono },
  owner: { color: C.code, fontSize: 11.5, fontFamily: mono, maxWidth: 90 },
  sum: { color: C.text, fontSize: 12.5, flex: 1 },
  refChip: {
    color: C.accent,
    fontSize: 10.5,
    fontFamily: mono,
    borderWidth: 1,
    borderColor: C.userBorder,
    backgroundColor: C.userBg,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
    maxWidth: 140,
  },

  drawer: {
    width: 380,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: C.border,
    backgroundColor: C.bg,
  },
  drawerFill: { flex: 1, width: '100%', borderLeftWidth: 0 },
  // Fullscreen keeps the drawer as a floating card over the canvas.
  drawerCard: {
    position: 'absolute',
    top: 14,
    right: 14,
    bottom: 14,
    width: 380,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.bg,
    overflow: 'hidden',
    shadowColor: '#12161c',
    shadowOpacity: 0.12,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  drawerPad: { padding: 14, gap: 6 },
  dTitle: { color: C.text, fontSize: 14, fontWeight: '600' },
  dOwner: { color: C.dim, fontSize: 12, fontFamily: mono },
  close: { color: C.dim, fontSize: 14 },
  hashFull: { color: C.accent, fontSize: 12, fontFamily: mono },
  reset: { color: C.down, fontSize: 12, fontFamily: mono, marginTop: 2 },
  refChipBig: { color: C.accent, fontSize: 12, fontFamily: mono },
  section: {
    color: C.dim,
    fontSize: 11,
    fontFamily: mono,
    marginTop: 10,
    textTransform: 'uppercase',
  },
  payload: {
    color: C.text,
    fontSize: 12,
    fontFamily: mono,
    lineHeight: 17,
    backgroundColor: C.surface,
    borderRadius: 8,
    padding: 10,
  },
  link: { color: C.accent, fontSize: 12, fontFamily: mono, paddingVertical: 2 },
  dim: { color: C.dim, fontSize: 12, fontFamily: mono },

  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: C.bg,
  },

  handle: {
    width: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.bg,
    ...(Platform.OS === 'web' ? ({ cursor: 'col-resize' } as object) : null),
  },
  handleBar: { width: 2, borderRadius: 1, height: '100%', backgroundColor: C.border },
  shield: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    ...(Platform.OS === 'web' ? ({ cursor: 'col-resize' } as object) : null),
  },

  jump: {
    position: 'absolute',
    left: '50%',
    transform: [{ translateX: -17 }],
    bottom: 16,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: C.bg,
    borderWidth: 1,
    borderColor: C.border,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  jumpText: { color: C.accent, fontSize: 15, fontWeight: '600' },
})
