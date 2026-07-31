import { useCallback, useMemo, useRef, useState } from 'react'
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'

import type { Block } from './machine'
import type { Screens } from './screens'
import { C, mono } from './theme'

/**
 * The tape viewer: the machine's own git log. List-first with a narrow lane
 * rail (never a canvas), monospace hashes that copy and navigate, a detail
 * drawer that keeps the list in place, and parent/child links both ways —
 * the tape has real parents, so it can do what content-addressed explorers
 * cannot. Typed summaries first, raw payload one press away.
 */

const TYPE: Record<string, { mark: string; color: string }> = {
  user: { mark: 'U', color: '#2f6fd0' },
  assistant: { mark: 'A', color: '#15803d' },
  call: { mark: '→', color: '#0e7490' },
  result: { mark: '←', color: '#64748b' },
  mount: { mark: '⊕', color: '#7c3aed' },
  ref: { mark: '⊗', color: '#c2410c' },
  data: { mark: 'D', color: '#b91c1c' },
}

const LANES = ['#0e7490', '#7c3aed', '#c2410c', '#15803d', '#b91c1c', '#2f6fd0']

const oneLine = (v: unknown, n: number) =>
  String(typeof v === 'string' ? v : JSON.stringify(v))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n)

function summary(b: Block): string {
  const p = b.payload
  if (b.type === 'call') return `${p?.name}(${oneLine(p?.args ?? '', 70)})`
  if (b.type === 'result') return `${p?.name} ← ${oneLine(p?.output ?? '', 70)}`
  if (b.type === 'mount')
    return `${p?.region}/${p?.key}${p?.value == null ? ' (removed)' : ''}`
  if (b.type === 'ref') return `${p?.name} → ${String(p?.at ?? '').slice(0, 8)}`
  if (b.type === 'data') return `${p?.media ?? 'bytes'}, ${p?.size ?? '?'} b`
  return oneLine(p, 90)
}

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
  const list = useRef<FlatList<Block>>(null)
  const following = useRef(true)
  const [away, setAway] = useState(false)

  // Which line each block lives on, and how deep — the lane rail.
  const lane = useMemo(() => {
    const home = new Map<string, { depth: number; color: string }>()
    const depthOf = new Map<string, number>()
    const colorOf = (id: string) => {
      let h = 0
      for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
      return LANES[h % LANES.length]!
    }
    for (const [id, scr] of screens.all) {
      let d = 1
      for (let p = scr; p && p.parent !== 'main'; p = screens.all.get(p.parent)!) d++
      depthOf.set(id, d)
    }
    for (const [id, rows] of screens.rows) {
      if (id === 'main') continue
      for (const b of rows)
        home.set(b.hash, { depth: depthOf.get(id) ?? 1, color: colorOf(id) })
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

  const jump = useCallback(
    (hash: string) => {
      setSelected(hash)
      const b = byHash.get(hash)
      if (!b) return fetchBlock(hash)
      const i = filtered.indexOf(b)
      if (i >= 0)
        list.current?.scrollToIndex({ index: i, viewPosition: 0.4, animated: false })
    },
    [byHash, filtered, fetchBlock],
  )

  const sel = selected ? byHash.get(selected) : undefined

  const drawer = sel && (
    <ScrollView style={s.drawer} contentContainerStyle={s.drawerPad}>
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
    <View style={s.root}>
      <View style={s.bar}>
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

      <View style={s.split}>
        <FlatList
          ref={list}
          style={s.flex}
          data={filtered}
          keyExtractor={(b) => b.hash}
          onStartReached={() => live && loadOlder()}
          onStartReachedThreshold={0.5}
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          onScroll={(e) => {
            const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent
            const f = contentOffset.y + layoutMeasurement.height >= contentSize.height - 48
            following.current = f
            setAway((a) => (a === !f ? a : !f))
          }}
          scrollEventThrottle={64}
          onContentSizeChange={() =>
            live && following.current && list.current?.scrollToEnd({ animated: false })
          }
          onScrollToIndexFailed={({ index }) =>
            list.current?.scrollToOffset({ offset: index * 40, animated: false })
          }
          ListHeaderComponent={
            <Text style={s.older}>{exhausted ? '— genesis —' : live ? '· · ·' : `filtered: ${filtered.length} of ${blocks.length} loaded`}</Text>
          }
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
        />
        {wide && drawer}
      </View>

      {!wide && sel && <View style={s.overlay}>{drawer}</View>}

      {away && live && (
        <Pressable
          onPress={() => {
            following.current = true
            setAway(false)
            list.current?.scrollToEnd({ animated: false })
          }}
          style={({ pressed }) => [s.jump, pressed && { opacity: 0.7 }]}
        >
          <Text style={s.jumpText}>↓</Text>
        </Pressable>
      )}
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
  drawerPad: { padding: 14, gap: 6 },
  dTitle: { color: C.text, fontSize: 14, fontWeight: '600' },
  dOwner: { color: C.dim, fontSize: 12, fontFamily: mono },
  close: { color: C.dim, fontSize: 14 },
  hashFull: { color: C.accent, fontSize: 12, fontFamily: mono },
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
