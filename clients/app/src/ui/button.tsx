import type {ButtonProps} from './contracts.ts'
import { Ionicons } from '@expo/vector-icons'
import { Platform, Pressable, Text, View } from 'react-native'
import { useTheme } from './theme.tsx'
import {useCompactControls} from './control-density.tsx'

export function Button({ label, accessibilityLabel, onPress, disabled = false, icon, primary = false, compact = false, selected = false }: ButtonProps) {
  const { color } = useTheme(), dense = useCompactControls()
  const ink = primary ? color.onAccent : selected ? color.accent : color.secondary
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    {...(Platform.OS === 'web' && compact ? {title: label} : {})}
    style={({ pressed }) => ({ minWidth: Platform.OS === 'web' ? 44 : 48, minHeight: Platform.OS === 'web' ? dense && !compact ? 34 : 44 : 48, paddingHorizontal: compact ? 10 : 14, borderRadius: dense ? 8 : 12,
      borderWidth: dense && !compact ? 1 : 0, borderColor: primary || selected ? 'transparent' : color.border,
      backgroundColor: primary ? color.accent : selected ? color.accentSoft : pressed ? color.fill : dense && !compact ? color.surface : 'transparent', opacity: disabled ? 0.4 : pressed && primary ? 0.75 : 1, alignItems: 'center', justifyContent: 'center' })}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>{icon && <Ionicons name={icon} size={20} color={ink} />}
      {!compact && <Text style={{ color: ink, fontSize: dense ? 12 : 14, fontWeight: '600' }}>{label}</Text>}</View>
  </Pressable>
}
