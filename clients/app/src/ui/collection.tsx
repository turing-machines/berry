import type {IconName} from './glyphs.ts'
import {Children, useState, type ReactNode} from 'react'
import {ScrollView, View, useWindowDimensions} from 'react-native'
import {Text, TextInput} from './text.tsx'
import {Icon} from './icon.tsx'
import {useStyle} from './style.tsx'
import {Button} from './button.tsx'
import {useCompactControls} from './control-density.tsx'
import {useBarLift} from './window-inset.tsx'
export {Disclosure as Details} from './disclosure.tsx'

export function CollectionPage({title, description, children, actions}: {title: string; description: string; children: ReactNode; actions?: ReactNode}) {
  const {color, scaled, font} = useStyle(), {width} = useWindowDimensions(), lift = useBarLift()
  // The scrollbar's room is kept, so content never shifts when a list grows past the window.
  return <ScrollView style={{flex: 1, minWidth: 0, marginTop: -lift, ...({scrollbarGutter: 'stable'} as object)}} contentContainerStyle={{width: '100%', maxWidth: scaled(1040), alignSelf: 'center',
    padding: scaled(width < 600 ? 18 : 36), paddingTop: scaled(width < 600 ? 18 : 36) + lift, gap: scaled(24)}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: scaled(12)}}><View style={{gap: scaled(8), flexGrow: 1, flexBasis: scaled(240)}}>
      <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(28), fontWeight: font.weight.bold, letterSpacing: scaled(-0.6)}}>{title}</Text>
      <Text style={{color: color.secondary, fontSize: scaled(15), lineHeight: scaled(23)}}>{description}</Text>
    </View>{actions}</View>
    {children}
  </ScrollView>
}

// Cards use the width they have: two equal columns when both stay readable.
export function CollectionGrid({children}: {children: ReactNode}) {
  const {width: window} = useWindowDimensions(), [width, setWidth] = useState(0), gap = 16
  const columns = (width || window) >= 720 ? 2 : 1, cell = columns === 1 || !width ? '100%' as const : (width - gap) / 2
  return <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{flexDirection: 'row', flexWrap: 'wrap', gap}}>
    {Children.map(children, child => <View style={{width: cell}}>{child}</View>)}
  </View>
}

export function CollectionSearch({label, value, onChange}: {label: string; value: string; onChange(value: string): void}) {
  const {color, scaled, radius} = useStyle(), compact = useCompactControls()
  return <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(10), borderRadius: radius(compact ? 8 : 12), borderWidth: 1, borderColor: color.border, backgroundColor: compact ? color.panel : color.surface, paddingHorizontal: scaled(14)}}>
    <Icon name="search" size={18} color={color.muted} />
    <TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={color.muted} value={value} onChangeText={onChange}
      style={{flex: 1, minWidth: 0, color: color.ink, fontSize: scaled(compact ? 13 : 15), paddingVertical: scaled(compact ? 10 : 14)}} />
    {!!value && <Button label={`Clear ${label.toLowerCase()}`} icon="close" compact onPress={() => onChange('')} />}
  </View>
}

export function CollectionEmpty({icon, title, description, children}: {icon: IconName; title: string; description: string; children?: ReactNode}) {
  const {color, scaled, font} = useStyle()
  return <View style={{alignItems: 'center', paddingVertical: scaled(48), paddingHorizontal: scaled(20), gap: scaled(12)}}>
    <CollectionIcon icon={icon} />
    <Text style={{color: color.ink, fontWeight: font.weight.semibold, fontSize: scaled(17), textAlign: 'center'}}>{title}</Text>
    <Text style={{color: color.secondary, lineHeight: scaled(22), maxWidth: scaled(400), textAlign: 'center'}}>{description}</Text>
    {children}
  </View>
}

export function CollectionIcon({icon}: {icon: IconName}) {
  const {color, scaled, radius} = useStyle()
  return <View style={{width: scaled(44), height: scaled(44), flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: radius(14), backgroundColor: color.accentSoft}}>
    <Icon name={icon} size={22} color={color.accent} />
  </View>
}

export function StatusLabel({label, attention = false}: {label: string; attention?: boolean}) {
  const {color, scaled, radius} = useStyle()
  return <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(6), alignSelf: 'flex-start'}}>
    <View style={{width: scaled(6), height: scaled(6), borderRadius: radius(3), backgroundColor: attention ? color.danger : color.muted}} />
    <Text style={{color: attention ? color.danger : color.secondary, fontSize: scaled(13)}}>{label}</Text>
  </View>
}

/** Join names as an English list: "A", "A and B", "A, B and C". */
export function listText(items: readonly string[]) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

export function displayName({title, name}: {title?: string; name: string}) {
  return title ?? name.replace(/[_-]+/g, ' ').replace(/^./, letter => letter.toUpperCase())
}
