import { StyleSheet, Text, View } from 'react-native'

import { C, mono } from './theme'
import type { Action } from './surface'

/**
 * The HTML escape hatch, native side: no sandbox worth trusting without a
 * WebView, so the surface detaches honestly instead of rendering blind.
 * The web side (html-surface.web.tsx) renders a sandboxed iframe.
 */
export default function HtmlSurface(_props: {
  html?: string
  src?: string
  onAction: (a: Action) => void
}) {
  return (
    <View style={s.box}>
      <Text style={s.text}>HTML surface — open the web client to see it</Text>
    </View>
  )
}

const s = StyleSheet.create({
  box: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    padding: 16,
    backgroundColor: C.surface,
  },
  text: { color: C.dim, fontSize: 12, fontFamily: mono },
})
