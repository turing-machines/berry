import type {ButtonProps} from './contracts.ts'
import {Icon} from './icon.tsx'
import {Platform, Pressable, View} from 'react-native'
import {Text} from './text.tsx'
import { useStyle } from './style.tsx'
import {useCompactControls, useToolbarControls} from './control-density.tsx'

export function Button({ label, accessibilityLabel, onPress, disabled = false, icon, primary = false, compact = false, selected = false }: ButtonProps) {
  const { color, scaled, radius, font, selection } = useStyle(), dense = useCompactControls(), small = useToolbarControls()
  // A primary action that cannot run yet reads as plainly inactive, not as a
  // faded accent that looks broken.
  const idle = primary && disabled
  // A style that marks selection by ink alone gives the selected control its
  // strongest ink and weight, never a fill.
  const marked = selected && selection === 'ink'
  const ink = idle ? color.muted : primary ? color.onAccent : marked ? color.ink : selected ? color.accent : color.secondary
  const size = scaled(small ? 28 : Platform.OS === 'web' ? 44 : 48)
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    {...(Platform.OS === 'web' && compact ? {title: label} : {})}
    style={({ pressed }) => ({ minWidth: size, minHeight: !small && Platform.OS === 'web' && dense && !compact ? scaled(34) : size, paddingHorizontal: scaled(small ? compact ? 4 : 8 : compact ? 10 : 14), borderRadius: radius(small ? 6 : dense ? 8 : 12),
      borderWidth: dense && !compact ? 1 : 0, borderColor: primary || selected ? 'transparent' : color.border,
      backgroundColor: idle ? color.fill : primary ? color.accent : selected ? marked ? 'transparent' : color.accentSoft : pressed ? color.fill : dense && !compact ? color.surface : 'transparent', opacity: idle ? 1 : disabled ? 0.4 : pressed && primary ? 0.75 : 1, alignItems: 'center', justifyContent: 'center' })}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: scaled(small ? 5 : 7) }}>{icon && <Icon name={icon} size={small ? 15 : 18} color={ink} />}
      {!compact && <Text style={{ color: ink, fontSize: scaled(dense || small ? 12 : 14), fontWeight: marked ? font.weight.bold : font.weight.semibold }}>{label}</Text>}</View>
  </Pressable>
}
