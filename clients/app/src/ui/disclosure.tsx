import {useState, type ReactNode} from 'react'
import {Pressable, View} from 'react-native'
import {Text} from './text.tsx'
import {Icon} from './icon.tsx'
import {useStyle} from './style.tsx'

/** Groups expand in document flow. The surrounding page or dialog owns scrolling. */
export function Disclosure({label = 'Technical details', description, actions, children, collapsible = true, variant = 'details'}: {
  label?: string; description?: string | undefined; actions?: ReactNode; children: ReactNode
  collapsible?: boolean; variant?: 'details' | 'section'
}) {
  const {color, scaled, font, radius} = useStyle(), [open, setOpen] = useState(false)
  const section = variant === 'section'
  const title = <Text accessibilityRole={collapsible ? undefined : 'header'} style={{color: section ? color.ink : color.secondary,
    fontSize: scaled(section ? 15 : 14), fontWeight: section ? font.weight.semibold : font.weight.normal, flexShrink: 1}}>{label}</Text>
  return <View style={{minWidth: 0, flexShrink: 0, gap: scaled(section ? 12 : 8)}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: scaled(16), rowGap: scaled(6)}}>
      <View style={{minWidth: 0, flexGrow: 1, flexShrink: 1, gap: scaled(4)}}>
        {collapsible ? <Pressable accessibilityRole="button" accessibilityLabel={label} aria-expanded={open} accessibilityState={{expanded: open}}
          onPress={() => setOpen(value => !value)} style={{minHeight: scaled(44), flexDirection: 'row', alignItems: 'center', gap: scaled(6), alignSelf: 'flex-start', maxWidth: '100%'}}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} color={color.muted} />
          {title}
        </Pressable> : title}
        {!!description && <Text style={{color: color.secondary, fontSize: scaled(13), lineHeight: scaled(19)}}>{description}</Text>}
      </View>
      {actions}
    </View>
    {(!collapsible || open) && <View testID="details-content" accessibilityLabel={`${label} content`}
      style={{minWidth: 0, flexShrink: 0, gap: scaled(8), ...(section
        ? {paddingTop: scaled(4), borderTopWidth: 1, borderColor: color.border}
        : {padding: scaled(14), borderRadius: radius(10), backgroundColor: color.fill})}}>{children}</View>}
  </View>
}
