import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { PanResponder, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import Svg, { Circle, Defs, G, Path, Pattern, Rect, Text as SvgText } from 'react-native-svg'

import type { Block } from './machine'
import type { Screens } from './screens'
import { TYPE, laneColor, summary } from './tape-glyphs'
import { C, mono } from './theme'

/**
 * The tape as a graph: the same DAG the list linearizes, drawn in the
 * commit-graph shape — time flows down, genesis on top, the tip at the
 * bottom; each line of the tape holds a column, edges are real parents
 * with arrows riding the flow. The canvas pans and zooms like a map:
 * drag anywhere, pinch on touch, ⌘/ctrl-scroll on the web (plain scroll
 * pans, the Freeform grammar). A tap picks a block for the drawer; the
 * layout is deterministic — the same tape always draws the same picture.
 */

const NODE_W = 150
const NODE_H = 36
const ROW = 58
const COL = 184
const PAD_X = 110
const PAD_Y = 70
const K_MIN = 0.08
const K_MAX = 3
/** Main-line edges stay quiet; a colored edge means a line forked or merged. */
const MAIN_EDGE = '#c9d2dd'
const WEB = Platform.OS === 'web'

type Node = { b: Block; x: number; y: number; row: number; col: number; color: string }
/** off — the arrival port's x-offset on the child's top side; out — the
 * departure port's on the parent's bottom side. Assigned by one rule. */
type Edge = { from: Node; to: Node; merge: boolean; color: string; off: number; out: number }
type XF = { x: number; y: number; k: number }

export type TapeGraphHandle = { centerOn: (hash: string) => void }

const clampK = (k: number) => Math.min(Math.max(k, K_MIN), K_MAX)
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export const TapeGraph = forwardRef<
  TapeGraphHandle,
  {
    blocks: Block[]
    screens: Screens
    selected: string | null
    onSelect: (hash: string | null) => void
    refsAt: Map<string, string[]>
    /** Filter highlight: null = everything lit, a set = the rest dims. */
    matched: Set<string> | null
    exhausted: boolean
    loadOlder: () => void
    full: boolean
    onToggleFull: () => void
  }
>(function TapeGraph(
  { blocks, screens, selected, onSelect, refsAt, matched, exhausted, loadOlder, full, onToggleFull },
  handle,
) {
  // ── Layout: git-graph lanes. 'berry' owns column 0; every other line
  // takes the lowest column free across its lifespan on the tape; floating
  // content roots hang in the gutter column left of the root.
  const { nodes, edges, byHash, bounds } = useMemo(() => {
    const homeOf = new Map<string, string>()
    for (const [id, rows] of screens.rows) for (const b of rows) homeOf.set(b.hash, id)

    // Floating content roots: a parentless block nobody continues as a
    // first parent is on NO line — the seed's texts, any brought-in root
    // content. The FILE interleaves them with the lines (append order);
    // the graph must not: they hang in the content gutter LEFT of the
    // root column, held to the lines only by dashed pin edges (a merge's
    // second parent) and by their ⊗ name chips — content is pointed at,
    // never lived through.
    const continued = new Set<string>()
    for (const b of blocks) if (b.parents[0]) continued.add(b.parents[0])
    const floating = new Set<string>()
    for (const b of blocks) if (b.parents.length === 0 && !continued.has(b.hash)) floating.add(b.hash)

    const span = new Map<string, { first: number; last: number }>()
    blocks.forEach((b, i) => {
      if (floating.has(b.hash)) return
      const id = homeOf.get(b.hash) ?? 'berry'
      const sp = span.get(id)
      if (!sp) span.set(id, { first: i, last: i })
      else sp.last = i
    })

    const colOf = new Map<string, number>([['berry', 0]])
    const busyUntil: number[] = [Infinity]
    for (const [id, sp] of [...span.entries()].sort((a, b) => a[1].first - b[1].first)) {
      if (id === 'berry') continue
      let c = 1
      while ((busyUntil[c] ?? -1) >= sp.first) c++
      busyUntil[c] = sp.last
      colOf.set(id, c)
    }

    const nodes: Node[] = blocks.map((b, i) => {
      if (floating.has(b.hash))
        return { b, row: i, col: -1, x: PAD_X - COL, y: PAD_Y + i * ROW, color: C.dim }
      const id = homeOf.get(b.hash) ?? 'berry'
      const col = colOf.get(id) ?? 0
      return {
        b,
        row: i,
        col,
        x: PAD_X + col * COL,
        y: PAD_Y + i * ROW,
        color: col === 0 ? MAIN_EDGE : laneColor(id),
      }
    })
    const byHash = new Map(nodes.map((n) => [n.b.hash, n]))

    const edges: Edge[] = []
    for (const n of nodes)
      n.b.parents.forEach((p, k) => {
        const from = byHash.get(p)
        if (!from) return
        const cross = from.col !== 0 || n.col !== 0
        edges.push({
          from,
          to: n,
          merge: k > 0,
          color: cross ? (n.col !== 0 ? n.color : from.color) : MAIN_EDGE,
          off: 0,
          out: 0,
        })
      })

    // ── Connectors, ONE rule for both sides (SSOT). Every block has ports
    // on its bottom (departures) and its top (arrivals), PORT_GAP apart —
    // the same spacing in and out, symmetric by construction. Ports are
    // assigned in the ANGULAR order of the far endpoints — the standard
    // port-ordering of layered graph drawing: edges of one block, laid
    // out in the circular order they actually leave in, cannot cross
    // each other locally. The angle folds both direction and steepness:
    // a leftward edge sits left of center, a rightward one right, and of
    // two same-side edges the shallower (farther, more horizontal) takes
    // the outer port. The straightest edge holds the center; a crowded
    // side shrinks its gap instead of leaving the pill.
    const PORT_GAP = 14
    const PORT_MAX = 60
    const allocate = (group: Edge[], keyOf: (e: Edge) => number, put: (e: Edge, o: number) => void) => {
      if (group.length <= 1) return
      const sorted = [...group].sort(
        (a, b) => keyOf(a) - keyOf(b) || a.to.row - b.to.row || a.from.row - b.from.row,
      )
      let h = 0
      for (let i = 1; i < sorted.length; i++)
        if (Math.abs(keyOf(sorted[i]!)) < Math.abs(keyOf(sorted[h]!))) h = i
      const gap = Math.min(PORT_GAP, PORT_MAX / Math.max(1, h, sorted.length - 1 - h))
      sorted.forEach((e, i) => put(e, gap * (i - h)))
    }
    const byFrom = new Map<Node, Edge[]>()
    const byTo = new Map<Node, Edge[]>()
    for (const e of edges) {
      byFrom.set(e.from, [...(byFrom.get(e.from) ?? []), e])
      byTo.set(e.to, [...(byTo.get(e.to) ?? []), e])
    }
    // Departures fan by the angle toward the child; arrivals by the angle
    // toward the parent — 0 is straight along the flow, negative left.
    for (const [, g] of byFrom)
      allocate(g, (e) => Math.atan2(e.to.x - e.from.x, e.to.y - e.from.y), (e, o) => (e.out = o))
    for (const [, g] of byTo)
      allocate(g, (e) => Math.atan2(e.from.x - e.to.x, e.to.y - e.from.y), (e, o) => (e.off = o))

    let maxCol = 0
    let minCol = 0
    for (const n of nodes) {
      maxCol = Math.max(maxCol, n.col)
      minCol = Math.min(minCol, n.col)
    }
    const bounds = {
      x0: PAD_X + minCol * COL - NODE_W / 2 - 48,
      y0: PAD_Y - NODE_H / 2 - 48,
      x1: PAD_X + maxCol * COL + NODE_W / 2 + 48,
      y1: PAD_Y + Math.max(0, nodes.length - 1) * ROW + NODE_H / 2 + 48,
    }
    return { nodes, edges, byHash, bounds }
  }, [blocks, screens])

  // ── The camera: one transform, state for paint, a ref for gesture math.
  const [xf, setXf] = useState<XF>({ x: 0, y: 0, k: 1 })
  const vref = useRef(xf)
  const apply = useCallback((v: XF) => {
    vref.current = v
    setXf(v)
  }, [])

  const sizeRef = useRef({ w: 0, h: 0 })
  const [size, setSize] = useState({ w: 0, h: 0 })
  const boundsRef = useRef(bounds)
  boundsRef.current = bounds
  const host = useRef<View>(null)
  const origin = useRef({ px: 0, py: 0 })

  const fitAll = useCallback(() => {
    const { w, h } = sizeRef.current
    const b = boundsRef.current
    if (!w || !h) return
    const bw = b.x1 - b.x0
    const bh = b.y1 - b.y0
    const k = clampK(Math.min(w / bw, h / bh, 1))
    apply({ k, x: (w - bw * k) / 2 - b.x0 * k, y: (h - bh * k) / 2 - b.y0 * k })
  }, [apply])

  // Born on the tip: fit the width, stand on the newest block — the same
  // place the list is born, in graph clothes.
  const inited = useRef(false)
  useEffect(() => {
    if (inited.current || !size.w || !nodes.length) return
    inited.current = true
    const { w, h } = sizeRef.current
    const b = boundsRef.current
    const bw = b.x1 - b.x0
    const bh = b.y1 - b.y0
    const k = clampK(Math.min(w / bw, 1))
    apply({
      k,
      x: (w - bw * k) / 2 - b.x0 * k,
      y: bh * k <= h ? (h - bh * k) / 2 - b.y0 * k : h - b.y1 * k - 12,
    })
  }, [size, nodes, apply])

  // Prepended history grows the top of the canvas; the camera holds still.
  const prevFirst = useRef<string | null>(null)
  useEffect(() => {
    const first = blocks[0]?.hash ?? null
    if (prevFirst.current && first && first !== prevFirst.current) {
      const j = blocks.findIndex((b) => b.hash === prevFirst.current)
      if (j > 0) {
        const v = vref.current
        apply({ ...v, y: v.y - j * ROW * v.k })
      }
    }
    prevFirst.current = first
  }, [blocks, apply])

  const zoomAt = useCallback(
    (px: number, py: number, factor: number) => {
      const v = vref.current
      const k = clampK(v.k * factor)
      const wx = (px - v.x) / v.k
      const wy = (py - v.y) / v.k
      apply({ k, x: px - wx * k, y: py - wy * k })
    },
    [apply],
  )

  useImperativeHandle(handle, () => ({
    centerOn: (hash: string) => {
      const n = byHash.get(hash)
      if (!n) return
      const { w, h } = sizeRef.current
      const k = Math.max(vref.current.k, 0.8)
      apply({ k, x: w / 2 - n.x * k, y: h / 2 - n.y * k })
    },
  }))

  // ── Gestures: the canvas owns every touch. A still finger is a tap —
  // resolved by our own hit test against the pills (SVG onPress rides a
  // Touchable the web renderer no longer has); a moving one pans; two
  // fingers pinch about their midpoint. Deltas are incremental, so
  // pinch→pan handoffs never jump.
  const last = useRef({ dx: 0, dy: 0 })
  const pinch = useRef<{ dist: number; mid: { x: number; y: number }; v: XF } | null>(null)
  const tap = useRef(false)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          last.current = { dx: 0, dy: 0 }
          pinch.current = null
          tap.current = true
          ;(host.current as any)?.measureInWindow?.((px: number, py: number) => {
            origin.current = { px, py }
          })
        },
        onPanResponderMove: (e, g) => {
          const t = e.nativeEvent.touches
          if (t.length >= 2) {
            tap.current = false
            const [a, b] = [t[0]!, t[1]!]
            const dist = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)
            const mid = {
              x: (a.pageX + b.pageX) / 2 - origin.current.px,
              y: (a.pageY + b.pageY) / 2 - origin.current.py,
            }
            if (!pinch.current) pinch.current = { dist, mid, v: { ...vref.current } }
            else {
              const p = pinch.current
              const k = clampK(p.v.k * (dist / p.dist))
              const wx = (p.mid.x - p.v.x) / p.v.k
              const wy = (p.mid.y - p.v.y) / p.v.k
              apply({ k, x: mid.x - wx * k, y: mid.y - wy * k })
            }
          } else {
            pinch.current = null
            if (Math.abs(g.dx) + Math.abs(g.dy) > 4) tap.current = false
            const v = vref.current
            apply({ ...v, x: v.x + g.dx - last.current.dx, y: v.y + g.dy - last.current.dy })
          }
          last.current = { dx: g.dx, dy: g.dy }
        },
        onPanResponderRelease: (e, g) => {
          if (!tap.current || Math.abs(g.dx) + Math.abs(g.dy) > 6) return
          const v = vref.current
          const wx = (e.nativeEvent.pageX - origin.current.px - v.x) / v.k
          const wy = (e.nativeEvent.pageY - origin.current.py - v.y) / v.k
          const hit = nodesRef.current.find(
            (n) => Math.abs(wx - n.x) <= NODE_W / 2 + 4 && Math.abs(wy - n.y) <= NODE_H / 2 + 4,
          )
          onSelect(hit ? (hit.b.hash === selectedRef.current ? null : hit.b.hash) : null)
        },
      }),
    [apply, onSelect],
  )

  // Web wheel: scroll pans, ⌘/ctrl-scroll (and the trackpad pinch, which
  // arrives as a ctrl-wheel) zooms at the cursor.
  useEffect(() => {
    if (!WEB) return
    const el = host.current as any
    if (!el?.addEventListener) return
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault()
      const r = el.getBoundingClientRect()
      if (ev.ctrlKey || ev.metaKey)
        zoomAt(ev.clientX - r.left, ev.clientY - r.top, Math.exp(-ev.deltaY * 0.01))
      else {
        const v = vref.current
        apply({ ...v, x: v.x - ev.deltaX, y: v.y - ev.deltaY })
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomAt, apply])

  // Hover (web): the same hit test the tap uses, fed by the mouse — a
  // pill under the cursor brightens with its edges, and the cursor turns
  // pointer. State changes only when the hovered pill changes, so panning
  // stays cheap.
  const [hover, setHover] = useState<string | null>(null)
  useEffect(() => {
    if (!WEB) return
    const el = host.current as any
    if (!el?.addEventListener) return
    const onMove = (ev: MouseEvent) => {
      const r = el.getBoundingClientRect()
      const v = vref.current
      const wx = (ev.clientX - r.left - v.x) / v.k
      const wy = (ev.clientY - r.top - v.y) / v.k
      const hit = nodesRef.current.find(
        (n) => Math.abs(wx - n.x) <= NODE_W / 2 + 4 && Math.abs(wy - n.y) <= NODE_H / 2 + 4,
      )
      const h = hit?.b.hash ?? null
      setHover((prev) => (prev === h ? prev : h))
    }
    const onLeave = () => setHover(null)
    const onDouble = (ev: MouseEvent) => {
      const r = el.getBoundingClientRect()
      zoomAt(ev.clientX - r.left, ev.clientY - r.top, 1.6)
    }
    el.addEventListener('mousemove', onMove)
    el.addEventListener('mouseleave', onLeave)
    el.addEventListener('dblclick', onDouble)
    return () => {
      el.removeEventListener('mousemove', onMove)
      el.removeEventListener('mouseleave', onLeave)
      el.removeEventListener('dblclick', onDouble)
    }
  }, [zoomAt])

  // ── The scene: memoized world, so panning only rewrites one transform.
  const scene = useMemo(() => {
    const dim = (h: string) => (matched ? !matched.has(h) : false)

    // ── Edge routing, two families, both deterministic and both under one
    // guarantee: a pill never covers an edge.
    // DIRECT — one smooth curve from the parent's south port to the
    // child's north port, used whenever the curve PROVABLY clears every
    // pill between the rows (sampled against the actual boxes): a free
    // path never grows an elbow.
    // CORRIDOR — when the direct way is blocked: the edge picks a
    // vertical channel (the child's column when clear, else the parent's,
    // else the gutter between them); overlapping edges spread across the
    // channel's real free gap in lanes; the path is orthogonal with
    // rounded turns, horizontal runs riding the pill-free bands between
    // rows and corners no wider than the cleared margin.
    const CHANNEL = 28 // corridor lane spread
    const M = 6 // clearance margin around a pill
    const R = 6 // corner radius — ≤ M, so turns stay inside cleared space

    const cubic = (a: number, b: number, c: number, d: number, t: number) => {
      const mt = 1 - t
      return mt * mt * mt * a + 3 * mt * mt * t * b + 3 * mt * t * t * c + t * t * t * d
    }
    const ends = (e: Edge) => ({
      x1: e.from.x + e.out,
      y1: e.from.y + NODE_H / 2,
      x2: e.to.x + e.off,
      y2: e.to.y - NODE_H / 2 - 7,
    })
    /** The direct curve's bend: vertical at both ports, gentle in between. */
    const bendOf = (y1: number, y2: number) => Math.min(60, (y2 - y1) * 0.35)
    const clearDirect = (e: Edge): boolean => {
      if (e.to.row - e.from.row <= 1) return true
      const { x1, y1, x2, y2 } = ends(e)
      const c = bendOf(y1, y2)
      // Sample the exact curve we would draw, densely enough that no pill
      // can hide between samples (a pill is 36px tall).
      const steps = Math.min(320, Math.max(24, Math.ceil((y2 - y1) / 12)))
      for (let s = 1; s < steps; s++) {
        const t = s / steps
        const x = cubic(x1, x1, x2, x2, t)
        const y = cubic(y1, y1 + c, y2 - c, y2, t)
        const k = Math.round((y - PAD_Y) / ROW)
        for (let kk = k - 1; kk <= k + 1; kk++) {
          if (kk <= e.from.row || kk >= e.to.row) continue
          const n = nodes[kk]
          if (!n) continue
          if (Math.abs(x - n.x) < NODE_W / 2 + M && Math.abs(y - n.y) < NODE_H / 2 + M) return false
        }
      }
      return true
    }
    const directD = (e: Edge): string => {
      const { x1, y1, x2, y2 } = ends(e)
      if (Math.abs(x1 - x2) < 0.5) return `M ${x1} ${y1} L ${x2} ${y2}`
      const c = bendOf(y1, y2)
      return `M ${x1} ${y1} C ${x1} ${y1 + c} ${x2} ${y2 - c} ${x2} ${y2}`
    }

    const direct = new Map<Edge, string>()
    const longs: Array<{ e: Edge; base: number }> = []
    for (const e of edges) {
      if (clearDirect(e)) {
        direct.set(e, directD(e))
        continue
      }
      const { x1, x2 } = ends(e)
      let childBlocked = false
      let parentBlocked = false
      for (let k = e.from.row + 1; k < e.to.row; k++) {
        if (nodes[k]!.col === e.to.col) childBlocked = true
        if (nodes[k]!.col === e.from.col) parentBlocked = true
      }
      const base = !childBlocked
        ? x2
        : !parentBlocked
          ? x1
          : x2 + (x1 === x2 ? (e.to.col === 0 ? -1 : 1) : Math.sign(x1 - x2)) * (COL / 2)
      longs.push({ e, base })
    }
    // The corridor guarantee: the drop must CLEAR every pill standing
    // between its rows. The pill boxes of the intermediate rows merge
    // into forbidden intervals; the free GAP around the channel base is
    // what the drop may use, and the group's lanes spread EVENLY inside
    // it (windowed to CHANNEL when the gap is wide, the whole gap when it
    // is narrow) — never sliding onto one shared boundary line.
    const dropX = (e: Edge, base: number, li: number, lanes: number): number => {
      const bad: Array<[number, number]> = []
      for (let k = e.from.row + 1; k < e.to.row; k++) {
        const n = nodes[k]!
        bad.push([n.x - NODE_W / 2 - M, n.x + NODE_W / 2 + M])
      }
      bad.sort((a, b) => a[0] - b[0])
      const merged: Array<[number, number]> = []
      for (const iv of bad) {
        const last = merged[merged.length - 1]
        if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1])
        else merged.push([iv[0], iv[1]])
      }
      // The free gaps between the forbidden intervals; pick the one
      // holding the base, else the nearest.
      const gaps: Array<[number, number]> = []
      let edge = -Infinity
      for (const [a, b] of merged) {
        gaps.push([edge, a])
        edge = b
      }
      gaps.push([edge, Infinity])
      let gap = gaps.find(([a, b]) => base >= a && base <= b)
      if (!gap)
        gap = gaps.reduce((best, g) =>
          Math.min(Math.abs(g[0] - base), Math.abs(g[1] - base)) <
          Math.min(Math.abs(best[0] - base), Math.abs(best[1] - base))
            ? g
            : best,
        )
      let lo = Math.max(gap[0], base - CHANNEL / 2)
      let hi = Math.min(gap[1], base + CHANNEL / 2)
      if (lo > hi) {
        if (base < gap[0]) {
          lo = gap[0]
          hi = Math.min(gap[1], gap[0] + CHANNEL)
        } else {
          hi = gap[1]
          lo = Math.max(gap[0], gap[1] - CHANNEL)
        }
      }
      if (lanes === 1) return Math.min(Math.max(base, lo), hi)
      return lo + (li * (hi - lo)) / (lanes - 1)
    }

    const xtOf = new Map<Edge, number>()
    const groups = new Map<number, Array<{ e: Edge; base: number }>>()
    for (const l of longs) {
      const key = Math.round(l.base)
      const g = groups.get(key) ?? []
      g.push(l)
      groups.set(key, g)
    }
    for (const [key, g] of groups) {
      // Lane ORDER inside a channel minimizes jog-over-drop crossings:
      // edges exiting leftward sit left of those exiting rightward, and
      // within a side the earlier a drop ENDS the closer it sits to its
      // exit — so a finished edge's horizontal jog never sweeps across a
      // neighbour still descending. Parallel spans (the common fan)
      // become crossing-free by construction. And ONLY edges that overlap
      // in rows spread: lanes are dealt per overlap COMPONENT, so a drop
      // that shares its channel with nobody at its rows stays exactly on
      // the base — a straight line never grows an elbow it does not need.
      const dirOf = (e: Edge) => Math.sign(ends(e).x2 - key) || 1
      g.sort((a, b) => {
        const da = dirOf(a.e)
        const db = dirOf(b.e)
        if (da !== db) return da - db
        return (
          (da < 0 ? a.e.to.row - b.e.to.row : b.e.to.row - a.e.to.row) ||
          a.e.from.row - b.e.from.row ||
          (a.e.to.b.hash < b.e.to.b.hash ? -1 : 1)
        )
      })
      const overlaps = (a: Edge, b: Edge) => a.from.row < b.to.row && b.from.row < a.to.row
      const comp: number[] = new Array(g.length).fill(-1)
      let nc = 0
      for (let i = 0; i < g.length; i++) {
        if (comp[i] !== -1) continue
        const stack = [i]
        comp[i] = nc
        while (stack.length) {
          const a = stack.pop()!
          for (let j = 0; j < g.length; j++)
            if (comp[j] === -1 && overlaps(g[a]!.e, g[j]!.e)) {
              comp[j] = nc
              stack.push(j)
            }
        }
        nc++
      }
      const depth: number[] = new Array(g.length).fill(0)
      const lanesOf: number[] = new Array(nc).fill(1)
      for (let i = 0; i < g.length; i++) {
        let d = 0
        for (let j = 0; j < i; j++)
          if (comp[j] === comp[i] && overlaps(g[i]!.e, g[j]!.e)) d = Math.max(d, depth[j]! + 1)
        depth[i] = d
        lanesOf[comp[i]!] = Math.max(lanesOf[comp[i]!]!, d + 1)
      }
      for (let i = 0; i < g.length; i++)
        xtOf.set(g[i]!.e, dropX(g[i]!.e, key, depth[i]!, lanesOf[comp[i]!]!))
    }

    /**
     * The corridor path: orthogonal with rounded turns. Horizontal runs
     * live on the pill-free bands between rows; the drop rides the
     * cleared channel; every corner radius is capped at the cleared
     * margin, so no turn can clip a pill it was routed around.
     */
    const orthoD = (e: Edge, xt: number): string => {
      const { x1, y1, x2, y2 } = ends(e)
      const jy = y1 + 16
      const by = y2 - 10
      const p: string[] = [`M ${x1} ${y1}`]
      const r1 = Math.min(R, Math.abs(xt - x1) / 2)
      if (r1 < 0.75) p.push(`L ${xt} ${jy}`)
      else {
        const s1 = Math.sign(xt - x1)
        p.push(`L ${x1} ${jy - r1}`)
        p.push(`Q ${x1} ${jy} ${x1 + s1 * r1} ${jy}`)
        p.push(`L ${xt - s1 * r1} ${jy}`)
        p.push(`Q ${xt} ${jy} ${xt} ${jy + r1}`)
      }
      const r2 = Math.min(R, Math.abs(x2 - xt) / 2)
      if (r2 < 0.75) p.push(`L ${x2} ${y2}`)
      else {
        const s2 = Math.sign(x2 - xt)
        p.push(`L ${xt} ${by - r2}`)
        p.push(`Q ${xt} ${by} ${xt + s2 * r2} ${by}`)
        p.push(`L ${x2 - s2 * r2} ${by}`)
        p.push(`Q ${x2} ${by} ${x2} ${by + r2}`)
        p.push(`L ${x2} ${y2}`)
      }
      return p.join(' ')
    }

    return (
      <>
        <Rect
          x={bounds.x0 - 4000}
          y={bounds.y0 - 4000}
          width={bounds.x1 - bounds.x0 + 8000}
          height={bounds.y1 - bounds.y0 + 8000}
          fill="url(#dots)"
        />
        {nodes.length > 0 && exhausted && (
          <SvgText
            x={PAD_X}
            y={bounds.y0 + 24}
            fill={C.dim}
            fontSize={11}
            fontFamily={mono}
            textAnchor="middle"
          >
            — genesis —
          </SvgText>
        )}
        {edges.map((e) => {
          const touched =
            (selected && (e.from.b.hash === selected || e.to.b.hash === selected)) ||
            (hover && (e.from.b.hash === hover || e.to.b.hash === hover))
          const { x2, y2: ay } = ends(e)
          const d = direct.get(e) ?? orthoD(e, xtOf.get(e) ?? x2)
          return (
            <G key={`${e.from.b.hash}:${e.to.b.hash}:${e.off}:${e.out}`}>
              <Path
                d={d}
                stroke={e.color}
                strokeWidth={touched ? 2.4 : 1.6}
                strokeOpacity={selected && !touched ? 0.3 : touched ? 1 : 0.95}
                strokeDasharray={e.merge ? '5,4' : undefined}
                fill="none"
              />
              <Path
                d={`M ${x2 - 4.5} ${ay} L ${x2 + 4.5} ${ay} L ${x2} ${ay + 7} Z`}
                fill={e.color}
                fillOpacity={selected && !touched ? 0.3 : touched ? 1 : 0.95}
              />
            </G>
          )
        })}
        {nodes.map((n) => {
          const t = TYPE[n.b.type] ?? { mark: '?', color: C.dim }
          const on = selected === n.b.hash
          const hv = !on && hover === n.b.hash
          const left = n.x - NODE_W / 2
          const names = refsAt.get(n.b.hash)
          return (
            <G key={n.b.hash} opacity={dim(n.b.hash) ? 0.22 : 1}>
              {names && (
                <SvgText x={left + 2} y={n.y - NODE_H / 2 - 7} fill={C.accent} fontSize={9} fontFamily={mono}>
                  {cut(names.map((x) => `⊗ ${x}`).join(' · '), 30)}
                </SvgText>
              )}
              {on && (
                <Rect
                  x={left - 4}
                  y={n.y - NODE_H / 2 - 4}
                  width={NODE_W + 8}
                  height={NODE_H + 8}
                  rx={13}
                  stroke={C.accent}
                  strokeOpacity={0.18}
                  strokeWidth={7}
                  fill="none"
                />
              )}
              <Rect
                x={left}
                y={n.y - NODE_H / 2}
                width={NODE_W}
                height={NODE_H}
                rx={10}
                fill={n.col < 0 ? C.surface : C.bg}
                stroke={on ? C.accent : hv ? '#9fb4d8' : C.border}
                strokeWidth={on ? 2 : hv ? 1.5 : 1}
                strokeDasharray={n.col < 0 && !on ? '5,4' : undefined}
              />
              <Rect x={left + 8} y={n.y - 9} width={3} height={18} rx={1.5} fill={t.color} />
              <SvgText x={left + 17} y={n.y + 4} fill={t.color} fontSize={11} fontWeight="700" fontFamily={mono}>
                {t.mark}
              </SvgText>
              <SvgText x={left + 30} y={n.y - 3} fill={C.dim} fontSize={9.5} fontFamily={mono}>
                {cut(`${n.b.hash.slice(0, 8)} ${n.b.by}`, 20)}
              </SvgText>
              <SvgText x={left + 30} y={n.y + 10} fill={C.text} fontSize={10}>
                {cut(summary(n.b), 19)}
              </SvgText>
            </G>
          )
        })}
      </>
    )
  }, [nodes, edges, bounds, selected, hover, matched, refsAt, exhausted])

  const zoomCenter = (f: number) => zoomAt(sizeRef.current.w / 2, sizeRef.current.h / 2, f)

  return (
    <View
      ref={host}
      style={[s.root, WEB && ({ cursor: hover ? 'pointer' : 'grab', userSelect: 'none' } as any)]}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout
        sizeRef.current = { w: width, h: height }
        setSize({ w: width, h: height })
        ;(host.current as any)?.measureInWindow?.((px: number, py: number) => {
          origin.current = { px, py }
        })
      }}
      {...pan.panHandlers}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id="dots" x="0" y="0" width="26" height="26" patternUnits="userSpaceOnUse">
            <Circle cx="1.2" cy="1.2" r="1.2" fill="#e7eaef" />
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill={C.bg} />
        <G transform={`translate(${xf.x.toFixed(2)}, ${xf.y.toFixed(2)}) scale(${xf.k.toFixed(4)})`}>
          {scene}
        </G>
      </Svg>

      {nodes.length === 0 && (
        <View style={s.emptyWrap} pointerEvents="none">
          <Text style={s.empty}>the tape is empty</Text>
        </View>
      )}

      {!exhausted && (
        <View style={s.olderWrap} pointerEvents="box-none">
          <Pressable onPress={loadOlder} style={({ pressed }) => [s.older, pressed && s.pressed]}>
            <Text style={s.olderText}>· · ·  load older</Text>
          </Pressable>
        </View>
      )}

      <View style={s.controls}>
        {(
          [
            [full ? '⤡' : '⤢', onToggleFull],
            ['＋', () => zoomCenter(1.25)],
            ['−', () => zoomCenter(0.8)],
            ['⌖', fitAll],
          ] as Array<[string, () => void]>
        ).map(([glyph, go]) => (
          <Pressable key={glyph} onPress={go} style={({ pressed }) => [s.btn, pressed && s.pressed]}>
            <Text style={s.btnText}>{glyph}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  )
})

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, overflow: 'hidden' },

  emptyWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: { color: C.dim, fontSize: 13 },

  olderWrap: { position: 'absolute', top: 12, left: 0, right: 0, alignItems: 'center' },
  older: {
    backgroundColor: C.bg,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    shadowColor: '#12161c',
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  olderText: { color: C.dim, fontSize: 11, fontFamily: mono },

  controls: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    backgroundColor: C.bg,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    overflow: 'hidden',
    shadowColor: '#12161c',
    shadowOpacity: 0.08,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 3,
  },
  btn: { width: 38, height: 34, alignItems: 'center', justifyContent: 'center' },
  btnText: { color: C.text, fontSize: 15, lineHeight: 18 },
  pressed: { opacity: 0.55, backgroundColor: C.surface },
})
