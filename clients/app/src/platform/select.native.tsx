import {useState} from 'react'
import {Pressable} from 'react-native'
import {Text} from '../ui/text.tsx'
import {Icon} from '../ui/icon.tsx'
import type {SelectProps} from '../ui/contracts.ts'
import {useControlDescription} from '../ui/control-density.tsx'
import {useStyle} from '../ui/style.tsx'
import {Dialog} from './dialog.tsx'
import {Choices} from './choices'

export function Select({label, value, options, disabled = false, change}: SelectProps) {
  const {color, scaled, radius} = useStyle(), description = useControlDescription(), [open, setOpen] = useState(false)
  const selected = options.find(option => option.value === value)
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={description}
      accessibilityState={{disabled, expanded: open}} disabled={disabled} onPress={() => setOpen(true)}
      style={({pressed}) => ({minHeight: scaled(48), minWidth: 0, borderWidth: 1, borderColor: color.border, borderRadius: radius(8),
        paddingHorizontal: scaled(11), flexDirection: 'row', alignItems: 'center', gap: scaled(8),
        backgroundColor: pressed ? color.fill : color.panel, opacity: disabled ? 0.6 : 1})}>
      <Text numberOfLines={1} style={{flex: 1, color: color.ink, fontSize: scaled(13)}}>{selected?.name ?? value}</Text>
      <Icon name="chevron-down" size={14} color={color.muted} />
    </Pressable>
    {!!selected?.description && <Text style={{color: color.secondary, fontSize: scaled(12), lineHeight: scaled(18)}}>{selected.description}</Text>}
    {open && <Dialog title={label} close={() => setOpen(false)}>
      <Choices label={label} selected={[value]} disabled={disabled} options={options.map(option => ({id: option.value,
        label: option.name, ...option.description || option.group ? {description: [option.group, option.description].filter(Boolean).join(' · ')} : {}}))}
        change={next => {setOpen(false); if (next !== value) change(next)}} />
    </Dialog>}
  </>
}
