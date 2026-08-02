import { useEffect, useState } from 'react'
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'

import HtmlSurface from './html-surface'
import { quoteText } from '../../src/core/view.ts'
import { tapeView, type Block } from './machine'
import { http } from './net'
import { C, mono } from './theme'

/**
 * The surface renderer: the driver of the chat display (docs/screen.md).
 * A surface block is data, never code — a flat component list validated
 * against this catalog. Unknown types render as labeled placeholders,
 * cycles are cut by a visited set, and the only interactivity is a named
 * intent handed back to the machine as a screen event.
 */

export type Action = { name?: string } & Record<string, unknown>

type Component = { id: string; type: string; children?: string[] } & Record<string, any>
type Spec = {
  root?: string
  /** Set on an update: the block hash of the surface this spec replaces in place. */
  at?: string
  components: Component[]
  placement?: string
  /** The data model; any component property may be {"path": "/a/b"} into it. */
  data?: Record<string, unknown>
}
type Data = Record<string, unknown>

type Parsed =
  | { kind: 'tree'; spec: Spec }
  | { kind: 'html'; html?: string; src?: string }
  | { kind: 'image'; src: string }
  | { kind: 'text'; text: string }

/** Models fence pages in markdown despite instructions — unwrap one fence. */
const unfence = (t: string): string => {
  const m = t.trim().match(/^```[a-z]*\s*\n([\s\S]*?)\n?```\s*$/i)
  return m ? m[1]! : t
}

/**
 * The one fenced surface a prose message may carry: models caption their
 * artifacts — read the artifact, keep the caption. Exactly one, or none:
 * two fenced specs in one message is a discussion, not an interface.
 */
const fencedSurface = (t: string): { inner: string; prose: string } | null => {
  const hits = [...t.matchAll(/```[a-z]*\s*\n([\s\S]*?)\n?```/gi)].filter((m) => {
    try {
      const s = JSON.parse(m[1]!)?.surface
      return !!s && typeof s === 'object'
    } catch {
      return false
    }
  })
  if (hits.length !== 1) return null
  const m = hits[0]!
  return {
    inner: m[1]!,
    prose: (t.slice(0, m.index) + t.slice(m.index! + m[0]!.length)).trim(),
  }
}

/** Children read charitably: models nest component objects despite the flat list — hoist them. */
const flatten = (spec: Spec): Spec => {
  const components: Component[] = []
  const hoist = (c: Component): string => {
    const kids = Array.isArray(c.children)
      ? c.children.map((k: unknown) =>
          k && typeof k === 'object' && typeof (k as Component).id === 'string'
            ? hoist(k as Component)
            : String(k),
        )
      : undefined
    components.push(kids ? { ...c, children: kids } : c)
    return c.id
  }
  for (const c of spec.components) if (c && typeof c === 'object') hoist(c)
  return { ...spec, components }
}

/** The payload's surface tree, if it carries one — flattened, prose split off. */
const treeOf = (text: string): Spec | null => {
  try {
    const s = JSON.parse(text)?.surface
    if (s && Array.isArray(s.components)) return flatten(s as Spec)
  } catch {
    /* not a spec */
  }
  return null
}

/** Numbers read charitably: models quote them ("gap": "10") — coerce or default. */
const num = (v: unknown, d: number): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}

/** RFC 7386 merge patch: objects merge deep, null deletes, anything else replaces. */
export const mergeData = (base: unknown, patch: unknown): any => {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch
  const out: Data = base && typeof base === 'object' && !Array.isArray(base) ? { ...(base as Data) } : {}
  for (const [k, v] of Object.entries(patch)) v === null ? delete out[k] : (out[k] = mergeData(out[k], v))
  return out
}

/** A JSON-Pointer walk ("/a/b"), absent keys reading as undefined. */
const pluck = (data: unknown, path: string): unknown =>
  path
    .split('/')
    .filter(Boolean)
    .reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Data)[k] : undefined), data)

/** A property is a literal, or {"path": "/a/b"} bound into the data model. */
const dyn = (v: unknown, data: Data): unknown =>
  v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Data).path === 'string'
    ? pluck(data, (v as Data).path as string)
    : v

/** Grow a nested object along a pointer — the shape mergeData understands. */
const grown = (obj: Data, path: string, value: unknown): Data => {
  const keys = path.split('/').filter(Boolean)
  if (!keys.length) return obj
  const out = { ...obj }
  let o: Data = out
  for (const k of keys.slice(0, -1)) {
    const next = o[k]
    o[k] = next && typeof next === 'object' && !Array.isArray(next) ? { ...(next as Data) } : {}
    o = o[k] as Data
  }
  o[keys[keys.length - 1]!] = value
  return out
}

// A result whose output is a page IS a page: read the output, not the
// JSON envelope around it — or a pinned call result never renders. A
// merged result WITHOUT output speaks its callee's tip — by the core's
// own quote rule, never a local one: the reply lives once on the tape,
// the display materializes it here.
const rawOf = (block: Block): string => {
  if (block.type === 'result' && typeof block.payload?.output !== 'string') {
    const quote = quoteText(tapeView, block)
    if (quote !== undefined) return quote
  }
  if (block.type === 'result' && typeof block.payload?.output === 'string')
    return block.payload.output
  return typeof block.payload === 'string' ? block.payload : JSON.stringify(block.payload, null, 2)
}

/** A spec without components is a data patch: {"surface": {"at"?, "data": {...}}} (screen.md §3). */
export const patchOf = (block: Block): { at?: string; data: Data } | null => {
  if (block.type !== 'assistant' && block.type !== 'result') return null
  const read = (text: string): { at?: string; data: Data } | null => {
    try {
      const s = JSON.parse(text)?.surface
      if (
        s &&
        typeof s === 'object' &&
        !Array.isArray(s.components) &&
        s.data &&
        typeof s.data === 'object'
      )
        return { at: typeof s.at === 'string' ? s.at : undefined, data: s.data as Data }
    } catch {
      /* not a patch */
    }
    return null
  }
  const raw = rawOf(block)
  const part = fencedSurface(raw)
  return read(unfence(raw)) ?? (part ? read(part.inner) : null)
}

/** The caption around a fenced surface, when the message carried one. */
export const proseOf = (block: Block): string | undefined => {
  if (block.type !== 'assistant') return undefined
  const part = fencedSurface(rawOf(block))
  return part?.prose || undefined
}

/**
 * The patches addressed to a surface block: the stretch of its line past it,
 * in tape order. A face also absorbs untargeted patches ("at" absent = the
 * current screen); a card only what names it. An unfound hash scans the
 * whole line — a pinned face's patches still apply.
 */
export function patchesFor(
  rows: Block[],
  hash: string,
  alsoUntargeted = false,
): Data[] | undefined {
  const i = rows.findIndex((b) => b.hash === hash)
  const out: Data[] = []
  for (let k = i + 1; k < rows.length; k++) {
    const p = patchOf(rows[k]!)
    if (p && (p.at === hash || (alsoUntargeted && !p.at))) out.push(p.data)
  }
  return out.length ? out : undefined
}

function parse(block: Block, pinned = false): Parsed {
  if (block.type === 'data') {
    // A data block renders by its media type (screen.md §3): the bytes live
    // in the blob store and are served at /blob/<hash> — the display embeds
    // the address, never the payload.
    const media = String(block.payload?.media ?? '')
    const src = `${http()}/blob/${block.hash}`
    if (media === 'text/html') return { kind: 'html', src }
    if (media.startsWith('image/')) return { kind: 'image', src }
    return { kind: 'text', text: `data block (${media || 'bytes'}, ${block.payload?.size ?? '?'} bytes)` }
  }
  const raw = rawOf(block)
  const text = unfence(raw)
  const whole = treeOf(text)
  if (whole) return { kind: 'tree', spec: whole }
  const part = fencedSurface(raw)
  if (part) {
    const tree = treeOf(part.inner)
    if (tree) return { kind: 'tree', spec: tree }
  }
  // Content declares itself only at the start — the strict rule that keeps a
  // message QUOTING a page from becoming one. An explicit pin has already
  // declared intent, so the page is taken from wherever it begins — a pin
  // must never die silently on a block that carries one. Either way the
  // render starts at the page, never at stray prose before it.
  const page = /<!doctype\s+html|<html[\s>]/i.exec(text)
  if (/^[\s\S]{0,64}?(<!doctype\s+html|doctype\s+html|<html[\s>])/i.test(text))
    return { kind: 'html', html: page ? text.slice(page.index) : text }
  if (pinned && page) return { kind: 'html', html: text.slice(page.index) }
  return { kind: 'text', text }
}

/**
 * Whether this block declares itself an interface that takes the face — the
 * strict content path. An explicitly PINNED block needs no such test: a pin
 * always materializes (a page as a page, media by type, prose as text) — an
 * act must never succeed into silence, or a fumbled pin hides instead of
 * showing itself. An inline-placed spec is content for the feed, not
 * a face — `inline` below tells it apart.
 */
export const renderable = (block: Block): boolean => {
  const p = parse(block)
  if (p.kind === 'tree') return !p.spec.at && p.spec.placement === 'screen'
  return p.kind !== 'text'
}

/** A spec carrying "at" is an update: it replaces that surface in place. */
export const updateOf = (block: Block): string | null => {
  const p = parse(block)
  return p.kind === 'tree' && typeof p.spec.at === 'string' ? p.spec.at : null
}

/** The newest update addressed to a surface block — its current version. */
export const versionFor = (rows: Block[], hash: string): Block | undefined => {
  for (let k = rows.length - 1; k >= 0; k--) if (updateOf(rows[k]!) === hash) return rows[k]
  return undefined
}

/** A spec that asks for the feed, not the face (screen.md §3). */
export const inline = (block: Block): boolean => {
  const p = parse(block)
  return p.kind === 'tree' && p.spec.placement !== 'screen' && !p.spec.at
}

/**
 * This display's component catalog — the single source of the vocabulary it
 * announces to the machine. Lives beside the renderer that implements it:
 * a component missing here is a component the switch below cannot draw.
 */
export const CATALOG: Record<string, string> = {
  column: 'children, gap',
  row: 'children, gap',
  card: 'children',
  text: 'text, size: title|body|dim',
  button: 'label, action',
  textfield: 'label, value, action on submit',
  image: 'url, height',
  divider: '',
  badge: 'text',
  progress: 'value 0..1',
  spacer: 'height',
  list: 'children',
}

export default function Surface({
  block,
  pinned,
  patches,
  onAction,
}: {
  block: Block
  pinned?: boolean
  /** Data patches addressed to this surface, in tape order (screen.md §3). */
  patches?: Data[]
  /** A user act, plus the data the user changed on this surface, if any. */
  onAction: (a: Action, data?: Data) => void
}) {
  const parsed = parse(block, pinned)
  // Inputs write here at their path; every event carries the accumulated
  // overlay — Action.Submit without wiring. Keyed by block: a new surface
  // starts clean.
  const [overlay, setOverlay] = useState<Data>({})
  useEffect(() => setOverlay({}), [block.hash])
  const emit = (a: Action) => onAction(a, Object.keys(overlay).length ? overlay : undefined)

  if (parsed.kind === 'html')
    return <HtmlSurface html={parsed.html} src={parsed.src} onAction={onAction} />
  if (parsed.kind === 'image')
    return (
      <Image
        source={{ uri: parsed.src }}
        resizeMode="contain"
        style={{ width: '100%', height: '100%', minHeight: 320 }}
      />
    )
  if (parsed.kind === 'text')
    return (
      <ScrollView contentContainerStyle={s.pad}>
        <Text style={s.plain}>
          {parsed.text.length > 2000
            ? `${parsed.text.slice(0, 2000)}\n… [${parsed.text.length} chars — the full block stays on the tape]`
            : parsed.text}
        </Text>
      </ScrollView>
    )

  return (
    <ScrollView contentContainerStyle={s.pad}>
      <Tree
        spec={parsed.spec}
        data={fold(parsed.spec, patches, overlay)}
        write={(path, v) => setOverlay((o) => grown(o, path, v))}
        onAction={emit}
      />
    </ScrollView>
  )
}

/**
 * The spec's tree. A root that names no component degrades to the forest —
 * every component nothing references, in order: an interface must never
 * render as silence (screen.md §3).
 */
function Tree({
  spec,
  data,
  write,
  onAction,
}: {
  spec: Spec
  data: Data
  write: (path: string, value: unknown) => void
  onAction: (a: Action) => void
}) {
  const byId = new Map(spec.components.map((c) => [c.id, c]))
  let roots = spec.root != null ? [spec.root] : []
  if (spec.root == null || !byId.has(spec.root)) {
    const kids = new Set(
      spec.components.flatMap((c) => (Array.isArray(c.children) ? c.children.map(String) : [])),
    )
    roots = spec.components.filter((c) => !kids.has(c.id)).map((c) => c.id)
  }
  return (
    <View style={{ gap: 8 }}>
      {roots.map((r) => (
        <Node
          key={r}
          id={r}
          byId={byId}
          seen={new Set()}
          data={data}
          write={write}
          onAction={onAction}
        />
      ))}
    </View>
  )
}

/** The view a component reads: the spec's data, patched, the user's overlay on top. */
const fold = (spec: Spec, patches: Data[] | undefined, overlay: Data): Data =>
  mergeData((patches ?? []).reduce(mergeData, spec.data ?? {}), overlay)

/**
 * The same tree at its message's place in the feed — full width, no
 * bubble, no height cap: the spec's own components frame it, and clipping
 * an interface hides controls. Only `{"surface"}` specs render inline —
 * HTML stays on the face, where the sandbox is.
 */
export function SurfaceCard({
  block,
  patches,
  onAction,
}: {
  block: Block
  patches?: Data[]
  onAction: (a: Action, data?: Data) => void
}) {
  const parsed = parse(block)
  const [overlay, setOverlay] = useState<Data>({})
  if (parsed.kind !== 'tree') return null
  return (
    <View style={s.inlineCard}>
      <Tree
        spec={parsed.spec}
        data={fold(parsed.spec, patches, overlay)}
        write={(path, v) => setOverlay((o) => grown(o, path, v))}
        onAction={(a) => onAction(a, Object.keys(overlay).length ? overlay : undefined)}
      />
    </View>
  )
}

function Node({
  id,
  byId,
  seen,
  data,
  write,
  onAction,
}: {
  id: string
  byId: Map<string, Component>
  seen: Set<string>
  data: Data
  write: (path: string, value: unknown) => void
  onAction: (a: Action) => void
}) {
  const c = byId.get(id)
  if (seen.has(id)) return null
  // A dangling id is shown, not swallowed — the unknown-type rule again.
  if (!c)
    return (
      <View style={s.unknown}>
        <Text style={s.unknownText}>{`⟨${id}?⟩`}</Text>
      </View>
    )
  const branch = new Set(seen).add(id)

  const kids = (c.children ?? []).map((k: string) => (
    <Node key={k} id={k} byId={byId} seen={branch} data={data} write={write} onAction={onAction} />
  ))
  const p = (key: string) => dyn(c[key], data)
  const gap = num(p('gap'), 8)

  switch (c.type) {
    case 'column':
      return <View style={{ gap }}>{kids}</View>
    case 'row':
      return <View style={[s.row, { gap }]}>{kids}</View>
    case 'card':
      return <View style={[s.card, { gap }]}>{kids}</View>
    case 'list':
      return (
        <View style={s.card}>
          {kids.map((k, i) => (
            <View key={i} style={i > 0 ? s.listItem : undefined}>
              {k}
            </View>
          ))}
        </View>
      )
    case 'text': {
      const style =
        c.size === 'title' ? s.title : c.size === 'dim' ? s.dimText : s.body
      return <Text style={style}>{String(p('text') ?? '')}</Text>
    }
    case 'button':
      return (
        <Pressable
          onPress={() => onAction({ ...(c.action ?? {}), name: c.action?.name ?? c.id })}
          style={({ pressed }) => [s.button, pressed && { opacity: 0.7 }]}
        >
          <Text style={s.buttonText}>{String(p('label') ?? c.id)}</Text>
        </Pressable>
      )
    case 'textfield':
      return <Field c={c} data={data} write={write} onAction={onAction} />
    case 'image': {
      // A tape-hosted asset is named by its /blob path; the port serves it,
      // so the address must be absolute against the port, not this bundle.
      const url = String(p('url') ?? '')
      return (
        <Image
          source={{ uri: url.startsWith('/') ? `${http()}${url}` : url }}
          style={{ width: '100%', height: num(p('height'), 180), borderRadius: 8 }}
          resizeMode="cover"
        />
      )
    }
    case 'divider':
      return <View style={s.divider} />
    case 'badge':
      return (
        <View style={s.badge}>
          <Text style={s.badgeText}>{String(p('text') ?? '')}</Text>
        </View>
      )
    case 'progress': {
      const value = Math.max(0, Math.min(1, Number(p('value') ?? 0)))
      return (
        <View style={s.track}>
          <View style={[s.fill, { width: `${value * 100}%` }]} />
        </View>
      )
    }
    case 'spacer':
      return <View style={{ height: num(p('height'), 12) }} />
    default:
      return (
        <View style={s.unknown}>
          <Text style={s.unknownText}>{`⟨${c.type}⟩`}</Text>
        </View>
      )
  }
}

/**
 * A textfield keeps its draft locally and writes it into the surface's data
 * at its path ("path", or /<id>) — so any event carries it, and any bound
 * component mirrors it. Submit additionally hands it back as the intent.
 */
function Field({
  c,
  data,
  write,
  onAction,
}: {
  c: Component
  data: Data
  write: (path: string, value: unknown) => void
  onAction: (a: Action) => void
}) {
  const path = typeof c.path === 'string' ? c.path : `/${c.id}`
  const [value, setValue] = useState(String(dyn(c.value, data) ?? ''))
  const submit = () => onAction({ ...(c.action ?? {}), name: c.action?.name ?? c.id, value })
  return (
    <View style={{ gap: 4 }}>
      {c.label != null && <Text style={s.dimText}>{String(dyn(c.label, data) ?? '')}</Text>}
      <TextInput
        style={s.field}
        value={value}
        onChangeText={(v) => {
          setValue(v)
          write(path, v)
        }}
        onSubmitEditing={submit}
        placeholder={String(c.placeholder ?? '')}
        placeholderTextColor={C.dim}
      />
    </View>
  )
}

const s = StyleSheet.create({
  pad: { padding: 16, gap: 8 },
  plain: { color: C.text, fontSize: 13, fontFamily: mono, lineHeight: 19 },

  inlineCard: { width: '100%', paddingVertical: 4 },

  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    padding: 14,
  },
  listItem: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: C.border,
    paddingTop: 8,
    marginTop: 8,
  },

  title: { color: C.text, fontSize: 17, fontWeight: '600' },
  body: { color: C.text, fontSize: 15, lineHeight: 22 },
  dimText: { color: C.dim, fontSize: 13 },

  button: {
    backgroundColor: C.accent,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    alignSelf: 'flex-start',
  },
  buttonText: { color: C.onAccent, fontSize: 14, fontWeight: '600' },

  field: {
    color: C.text,
    fontSize: 14,
    backgroundColor: C.bg,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },

  divider: { height: StyleSheet.hairlineWidth, backgroundColor: C.border },

  badge: {
    backgroundColor: C.userBg,
    borderWidth: 1,
    borderColor: C.userBorder,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
    alignSelf: 'flex-start',
  },
  badgeText: { color: C.accent, fontSize: 12, fontWeight: '600' },

  track: {
    height: 8,
    borderRadius: 4,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    overflow: 'hidden',
  },
  fill: { height: '100%', backgroundColor: C.accent },

  unknown: {
    borderWidth: 1,
    borderColor: C.border,
    borderStyle: 'dashed',
    borderRadius: 8,
    padding: 10,
  },
  unknownText: { color: C.dim, fontSize: 12, fontFamily: mono },
})
