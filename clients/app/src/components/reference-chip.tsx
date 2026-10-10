import type {ReactNode} from 'react'
import {Pressable, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import {useTheme} from '../theme.tsx'

// One client affordance for retained files and work. The caller supplies a
// verified destination and its opening action; this component grants nothing.
export function ReferenceChip({title, detail, icon, onOpen, hint, testID, busy = false}: {
  title: string; detail: string; icon: ReactNode; onOpen(): void; hint: string; testID?: string; busy?: boolean
}) {
  const {color} = useTheme()
  return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} accessibilityHint={hint}
    accessibilityState={{busy}} testID={testID} onPress={onOpen}
    style={({pressed}) => ({flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 68, borderRadius: 14,
      borderWidth: 1, borderColor: color.border, backgroundColor: pressed ? color.fill : color.panel, padding: 12})}>
    {icon}
    <View style={{flex: 1, minWidth: 0, gap: 4}}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={{color: color.ink, fontSize: 14, fontWeight: '600'}}>{title}</Text>
      <Text numberOfLines={2} style={{color: color.secondary, fontSize: 12}}>{detail}</Text>
    </View>
    <Ionicons name="chevron-forward" size={16} color={color.muted} />
  </Pressable>
}
