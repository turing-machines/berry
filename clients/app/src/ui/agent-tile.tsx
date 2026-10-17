import {Image, Platform, Text, View, type TextStyle} from 'react-native'

// An MCP Icon as a tile draws it: its data URI and the color theme it is for.
export type TileIcon = Readonly<{src: string; theme?: 'light' | 'dark'}>

// Monogram tiles take a steady colour from the name, as app icons differ.
const tints = ['#4f7cff', '#7a5cff', '#ff7a45', '#f2557a', '#22b07d', '#1fa2c8']

// An agent's own icon, like an application icon on a desktop taskbar. Without
// one, a monogram tile in its own colour, never a pale placeholder. Native
// image views cannot draw SVG, so they use a raster. The installed UI catalog
// draws its cards with this tile too: it has no style context, so its host
// passes the theme and the typeface, ink and weight of the letters.
export function AgentTile({name, icons, theme, size, round = false, tint, ink, font}: {name: string; icons?: readonly TileIcon[] | undefined
  theme: 'light' | 'dark'; size: number; round?: boolean; tint?: string | undefined; ink: string
  font: Readonly<{family: string | undefined; weight: TextStyle['fontWeight']}>}) {
  const usable = icons?.filter(icon => Platform.OS === 'web' || !icon.src.startsWith('data:image/svg+xml'))
  const icon = usable?.find(icon => icon.theme === theme) ?? usable?.find(icon => !icon.theme)
  const radius = round ? size / 2 : Math.round(size * 0.3)
  if (icon) return <Image accessible={false} source={{uri: icon.src}} resizeMode="contain" style={{width: size, height: size, borderRadius: radius, flexShrink: 0}} />
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase()
  return <View accessible={false} style={{width: size, height: size, borderRadius: radius,
    backgroundColor: tint ?? tints[[...name].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % tints.length],
    alignItems: 'center', justifyContent: 'center', flexShrink: 0}}>
    <Text style={{color: ink, fontSize: Math.round(size * 0.4), fontWeight: font.weight, ...(font.family ? {fontFamily: font.family} : {})}}>{initials || 'A'}</Text>
  </View>
}
