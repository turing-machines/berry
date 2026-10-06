import {Pressable, Text} from 'react-native'
import {useTheme} from '../theme.tsx'
import type {CheckboxProps} from './checkbox'

export function Checkbox({label, accessibilityLabel, checked, disabled, change}: CheckboxProps) {
  const {color} = useTheme()
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={accessibilityLabel} aria-checked={checked}
    disabled={disabled} onPress={change} style={{minHeight: 48, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8}}>
    <Text style={{color: disabled ? color.secondary : color.ink}}>{checked ? '☑' : '☐'} {label}</Text>
  </Pressable>
}
