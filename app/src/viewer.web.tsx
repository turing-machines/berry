import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'

import type { Block } from './machine'
import { http } from './net'
import { C, mono } from './theme'

/**
 * The data viewer: any blob on the tape, played, read or paged in place.
 * Web build — the browser already knows how to play video, page a PDF and
 * render text; we frame it. One component, used wherever bytes are tapped.
 */
export default function Viewer({ block, onClose }: { block: Block; onClose: () => void }) {
  const media = String(block.payload?.media ?? '')
  const name = String(block.payload?.name ?? block.hash)
  const kb = Math.max(1, Math.round(Number(block.payload?.size ?? 0) / 1024))
  const url = `${http()}/blob/${block.hash}`
  const pop = () => (globalThis as any).open?.(url, '_blank')
  const [broken, setBroken] = useState(false)
  const fail = () => setBroken(true)

  const fit = { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 12 }
  const body = broken ? (
    <View style={s.fallback}>
      <Text style={s.brokenText}>{`These bytes did not load as ${media || 'media'}.`}</Text>
      <Pressable onPress={pop}>
        <Text style={s.fallbackText}>{`Open ${name} externally ⇗`}</Text>
      </Pressable>
    </View>
  ) : media.startsWith('image/') ? (
    <img src={url} style={fit as any} onError={fail} />
  ) : media.startsWith('video/') ? (
    <video src={url} controls autoPlay style={fit as any} onError={fail} />
  ) : media.startsWith('audio/') ? (
    <audio src={url} controls autoPlay style={{ width: '100%' } as any} onError={fail} />
  ) : media === 'application/pdf' || media.startsWith('text/') || media === 'application/json' ? (
    <iframe
      src={url}
      style={{ width: '100%', height: '100%', border: 'none', borderRadius: 12, background: '#ffffff' } as any}
    />
  ) : (
    <Pressable onPress={pop} style={s.fallback}>
      <Text style={s.fallbackText}>{`Open ${name} ⇗`}</Text>
    </Pressable>
  )

  return (
    <Pressable style={s.overlay} onPress={onClose}>
      <Pressable style={s.sheet} onPress={() => {}}>
        <View style={s.bar}>
          <Text style={s.name} numberOfLines={1}>
            {name}
          </Text>
          <Text style={s.meta}>{`${media || 'bytes'} · ${kb} KB`}</Text>
          <Pressable onPress={pop} hitSlop={8}>
            <Text style={s.tool}>⇩</Text>
          </Pressable>
          <Pressable onPress={onClose} hitSlop={8}>
            <Text style={s.tool}>✕</Text>
          </Pressable>
        </View>
        <View style={s.body}>{body}</View>
      </Pressable>
    </Pressable>
  )
}

const s = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(10,12,16,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    zIndex: 10,
  },
  sheet: {
    width: '100%',
    maxWidth: 960,
    height: '88%',
    backgroundColor: C.bg,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.border,
    overflow: 'hidden',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: C.border,
    backgroundColor: C.surface,
  },
  name: { flex: 1, color: C.text, fontSize: 13.5, fontWeight: '600' },
  meta: { color: C.dim, fontSize: 11.5, fontFamily: mono },
  tool: { color: C.accent, fontSize: 15, paddingHorizontal: 2 },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 12 },
  fallback: { padding: 16, alignItems: 'center', gap: 10 },
  brokenText: { color: C.dim, fontSize: 13.5 },
  fallbackText: { color: C.accent, fontSize: 15 },
})
