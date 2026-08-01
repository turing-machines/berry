import { StyleSheet, Text, View } from 'react-native'

import { C } from './theme'

/**
 * A media preview for an attachment tile. Web build: the browser paints the
 * poster — an <img> keeps its own aspect, a <video> anchored at t=0.5s shows
 * a real frame. `hero` is the single-attachment mode: natural aspect ratio,
 * capped, never cropped; the grid mode is a square cover crop.
 */
export default function Thumb({
  url,
  media,
  hero,
}: {
  url: string
  media: string
  hero: boolean
}) {
  // Fixed boxes: media loads late, and a late height change under a bottom-
  // anchored list is a jump. Hero keeps its aspect via contain inside a
  // constant frame; the grid is a constant cover square.
  const style = hero
    ? ({
        width: 420,
        maxWidth: '100%',
        height: 320,
        objectFit: 'contain',
        display: 'block',
        borderRadius: 14,
        background: '#00000008',
      } as any)
    : ({ width: 128, height: 128, objectFit: 'cover', display: 'block', borderRadius: 14 } as any)
  if (media.startsWith('image/')) return <img src={url} style={style} />
  return (
    <View>
      <video src={`${url}#t=0.5`} muted preload="metadata" playsInline style={style} />
      <View style={s.badge} pointerEvents="none">
        <Text style={s.badgeText}>▶</Text>
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#ffffff',
    fontSize: 22,
    width: 44,
    height: 44,
    lineHeight: 44,
    textAlign: 'center',
    borderRadius: 22,
    backgroundColor: 'rgba(10,12,16,0.55)',
    overflow: 'hidden',
  },
})
