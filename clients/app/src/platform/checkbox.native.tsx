import {Pressable, Text} from 'react-native'
import {useTheme} from '../ui/theme.tsx'
import {Icon} from '../ui/icon.tsx'
import type {CheckboxProps} from '../ui/contracts.ts'

export function Checkbox({label, accessibilityLabel, checked, disabled, change}: CheckboxProps) {
  const {color} = useTheme()
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={accessibilityLabel} aria-checked={checked}
    disabled={disabled} onPress={change} style={{minHeight: 48, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8}}>
    <Icon name={checked ? 'checked' : 'unchecked'} size={17} color={checked && !disabled ? color.accent : color.secondary} />
    <Text style={{color: disabled ? color.secondary : color.ink}}>{label}</Text>
  </Pressable>
}
