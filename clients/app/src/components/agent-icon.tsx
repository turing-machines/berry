import {Image, Platform, Pressable, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Icon} from '../../../../machine/icon.ts'
import {useStyle} from '../ui/style.tsx'

// Monogram tiles take a steady colour from the name, as app icons differ.
const tints = ['#4f7cff', '#7a5cff', '#ff7a45', '#f2557a', '#22b07d', '#1fa2c8']

// An agent's own icon, like an application icon on a desktop taskbar. Without
// one, a monogram tile in its own colour, never a pale placeholder; the
// taskbar gives it the bar's ink instead. Native image views cannot draw SVG,
// so they use a raster.
export function AgentIcon({name, icons, size = 42, round = false, tint}: {name: string; icons?: readonly Icon[] | undefined; size?: number; round?: boolean; tint?: string}) {
  const {theme, color, font} = useStyle()
  const usable = icons?.filter(icon => Platform.OS === 'web' || !icon.src.startsWith('data:image/svg+xml'))
  const icon = usable?.find(icon => icon.theme === theme) ?? usable?.find(icon => !icon.theme)
  const radius = round ? size / 2 : Math.round(size * 0.3)
  if (icon) return <Image accessible={false} source={{uri: icon.src}} resizeMode="contain" style={{width: size, height: size, borderRadius: radius, flexShrink: 0}} />
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase()
  return <View accessible={false} style={{width: size, height: size, borderRadius: radius,
    backgroundColor: tint ?? tints[[...name].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % tints.length],
    alignItems: 'center', justifyContent: 'center', flexShrink: 0}}>
    <Text style={{color: tint ? color.surface : '#fff', fontSize: Math.round(size * 0.4), fontWeight: font.weight.semibold}}>{initials || 'A'}</Text>
  </View>
}

/** Navigation to an agent is a chip with its icon and name. */
export function AgentChip({title, icons, onPress}: {title: string; icons?: readonly Icon[] | undefined; onPress(): void}) {
  const {color, scaled, radius, font} = useStyle()
  return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} onPress={onPress}
    style={({pressed}) => ({alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: scaled(8), minHeight: scaled(36), paddingLeft: scaled(4), paddingRight: scaled(12),
      borderRadius: radius(18), borderWidth: 1, borderColor: color.border, backgroundColor: pressed ? color.fill : color.panel})}>
    <AgentIcon name={title} icons={icons} size={26} round />
    <Text numberOfLines={1} style={{color: color.ink, fontSize: scaled(13), fontWeight: font.weight.semibold}}>{title}</Text>
  </Pressable>
}
