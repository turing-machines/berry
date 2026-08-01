import { Image, StyleSheet, Text, View } from 'react-native'

import { C, mono } from './theme'

/** Native fallback: images preview, video shows a play square until a native poster lands. */
export default function Thumb({
  url,
  media,
  hero,
}: {
  url: string
  media: string
  hero: boolean
}) {
  const box = hero ? s.hero : s.grid
  if (media.startsWith('image/'))
    return <Image source={{ uri: url }} style={box} resizeMode={hero ? 'contain' : 'cover'} />
  return (
    <View style={[box, s.play]}>
      <Text style={s.playText}>▶</Text>
    </View>
  )
}

const s = StyleSheet.create({
  grid: { width: 128, height: 128, borderRadius: 14, backgroundColor: C.surface },
  hero: { width: 280, height: 280, borderRadius: 14, backgroundColor: C.surface },
  play: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: C.border },
  playText: { color: C.dim, fontSize: 26, fontFamily: mono },
})
