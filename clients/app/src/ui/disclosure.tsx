import {useState, type ReactNode} from 'react'
import {Pressable, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import {useTheme} from './theme.tsx'

/** Groups expand in document flow. The surrounding page or dialog owns scrolling. */
export function Disclosure({label = 'Technical details', description, actions, children, collapsible = true, variant = 'details'}: {
  label?: string; description?: string | undefined; actions?: ReactNode; children: ReactNode
  collapsible?: boolean; variant?: 'details' | 'section'
}) {
  const {color} = useTheme(), [open, setOpen] = useState(false)
  const section = variant === 'section'
  const title = <Text accessibilityRole={collapsible ? undefined : 'header'} style={{color: section ? color.ink : color.secondary,
    fontSize: section ? 15 : 14, fontWeight: section ? '600' : '400', flexShrink: 1}}>{label}</Text>
  return <View style={{minWidth: 0, flexShrink: 0, gap: section ? 12 : 8}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 6}}>
      <View style={{minWidth: 0, flexGrow: 1, flexShrink: 1, gap: 4}}>
        {collapsible ? <Pressable accessibilityRole="button" accessibilityLabel={label} aria-expanded={open} accessibilityState={{expanded: open}}
          onPress={() => setOpen(value => !value)} style={{minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%'}}>
          <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={color.muted} />
          {title}
        </Pressable> : title}
        {!!description && <Text style={{color: color.secondary, fontSize: 13, lineHeight: 19}}>{description}</Text>}
      </View>
      {actions}
    </View>
    {(!collapsible || open) && <View testID="details-content" accessibilityLabel={`${label} content`}
      style={{minWidth: 0, flexShrink: 0, gap: 8, ...(section
        ? {paddingTop: 4, borderTopWidth: 1, borderColor: color.border}
        : {padding: 14, borderRadius: 10, backgroundColor: color.fill})}}>{children}</View>}
  </View>
}
