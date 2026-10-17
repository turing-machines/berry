import {Pressable} from 'react-native'
import {Text} from '../ui/text.tsx'
import {useStyle} from '../ui/style.tsx'
import {Icon} from '../ui/icon.tsx'
import type {CheckboxProps} from '../ui/contracts.ts'

export function Checkbox({label, accessibilityLabel, checked, disabled, change}: CheckboxProps) {
  const {color, scaled} = useStyle()
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={accessibilityLabel} aria-checked={checked}
    disabled={disabled} onPress={change} style={{minHeight: scaled(48), paddingHorizontal: scaled(12), flexDirection: 'row', alignItems: 'center', gap: scaled(8)}}>
    <Icon name={checked ? 'checked' : 'unchecked'} size={17} color={checked && !disabled ? color.accent : color.secondary} />
    <Text style={{color: disabled ? color.secondary : color.ink}}>{label}</Text>
  </Pressable>
}
