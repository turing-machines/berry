import { Ionicons } from '@expo/vector-icons'
import { Platform, Pressable, Text, View } from 'react-native'
import { useTheme } from '../theme.tsx'

export type IconName = keyof typeof Ionicons.glyphMap
export function Button({ label, accessibilityLabel, onPress, disabled = false, icon, primary = false, compact = false, selected = false }: {
  label: string; accessibilityLabel?: string; onPress(): void; disabled?: boolean; icon?: IconName; primary?: boolean; compact?: boolean; selected?: boolean
}) {
  const { color } = useTheme()
  const ink = primary ? color.onAccent : selected ? color.accent : color.secondary
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ minWidth: Platform.OS === 'web' ? 44 : 48, minHeight: Platform.OS === 'web' ? 44 : 48, paddingHorizontal: compact ? 10 : 14, borderRadius: 12,
      backgroundColor: primary ? color.accent : selected ? color.accentSoft : pressed ? color.fill : 'transparent', opacity: disabled ? 0.4 : pressed && primary ? 0.75 : 1, alignItems: 'center', justifyContent: 'center' })}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>{icon && <Ionicons name={icon} size={20} color={ink} />}
      {!compact && <Text style={{ color: ink, fontSize: 14, fontWeight: '600' }}>{label}</Text>}</View>
  </Pressable>
}
