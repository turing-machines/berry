import { useState } from 'react'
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
import { http, type Block } from './machine'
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
type Spec = { root: string; components: Component[] }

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
  // A result whose output is a page IS a page: read the output, not the
  // JSON envelope around it — or a pinned call result never renders.
  const raw =
    block.type === 'result' && typeof block.payload?.output === 'string'
      ? block.payload.output
      : typeof block.payload === 'string'
        ? block.payload
        : JSON.stringify(block.payload, null, 2)
  const text = unfence(raw)
  try {
    const surface = JSON.parse(text)?.surface
    if (surface && typeof surface.root === 'string' && Array.isArray(surface.components))
      return { kind: 'tree', spec: surface as Spec }
  } catch {
    /* not JSON — html or plain text below */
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
 * Whether this block declares itself an interface — the strict content path.
 * An explicitly PINNED block needs no such test: a pin always materializes
 * (a page as a page, media by type, prose as text) — an act must never
 * succeed into silence, or a fumbled pin hides instead of showing itself.
 */
export const renderable = (block: Block): boolean => parse(block).kind !== 'text'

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
  onAction,
}: {
  block: Block
  pinned?: boolean
  onAction: (a: Action) => void
}) {
  const parsed = parse(block, pinned)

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

  const byId = new Map(parsed.spec.components.map((c) => [c.id, c]))
  return (
    <ScrollView contentContainerStyle={s.pad}>
      <Node id={parsed.spec.root} byId={byId} seen={new Set()} onAction={onAction} />
    </ScrollView>
  )
}

function Node({
  id,
  byId,
  seen,
  onAction,
}: {
  id: string
  byId: Map<string, Component>
  seen: Set<string>
  onAction: (a: Action) => void
}) {
  const c = byId.get(id)
  if (!c || seen.has(id)) return null
  const branch = new Set(seen).add(id)

  const kids = (c.children ?? []).map((k: string) => (
    <Node key={k} id={k} byId={byId} seen={branch} onAction={onAction} />
  ))
  const gap = typeof c.gap === 'number' ? c.gap : 8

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
      return <Text style={style}>{String(c.text ?? '')}</Text>
    }
    case 'button':
      return (
        <Pressable
          onPress={() => onAction({ ...(c.action ?? {}), name: c.action?.name ?? c.id })}
          style={({ pressed }) => [s.button, pressed && { opacity: 0.7 }]}
        >
          <Text style={s.buttonText}>{String(c.label ?? c.id)}</Text>
        </Pressable>
      )
    case 'textfield':
      return <Field c={c} onAction={onAction} />
    case 'image':
      return (
        <Image
          source={{ uri: String(c.url ?? '') }}
          style={{ width: '100%', height: c.height ?? 180, borderRadius: 8 }}
          resizeMode="cover"
        />
      )
    case 'divider':
      return <View style={s.divider} />
    case 'badge':
      return (
        <View style={s.badge}>
          <Text style={s.badgeText}>{String(c.text ?? '')}</Text>
        </View>
      )
    case 'progress': {
      const value = Math.max(0, Math.min(1, Number(c.value ?? 0)))
      return (
        <View style={s.track}>
          <View style={[s.fill, { width: `${value * 100}%` }]} />
        </View>
      )
    }
    case 'spacer':
      return <View style={{ height: c.height ?? 12 }} />
    default:
      return (
        <View style={s.unknown}>
          <Text style={s.unknownText}>{`⟨${c.type}⟩`}</Text>
        </View>
      )
  }
}

/** A textfield keeps its draft locally; submit hands it back as the intent. */
function Field({ c, onAction }: { c: Component; onAction: (a: Action) => void }) {
  const [value, setValue] = useState(String(c.value ?? ''))
  const submit = () => onAction({ ...(c.action ?? {}), name: c.action?.name ?? c.id, value })
  return (
    <View style={{ gap: 4 }}>
      {c.label != null && <Text style={s.dimText}>{String(c.label)}</Text>}
      <TextInput
        style={s.field}
        value={value}
        onChangeText={setValue}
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
