import type {ReactNode} from 'react'
import {Pressable, Text, View} from 'react-native'

// The installed Gen UI catalog and the conversation's closed publications share
// this leaf. Opening belongs to the enclosing presentation host, never to model code.
export function ReferenceChip({title, detail, icon, onOpen, hint, testID, color}: {
  title: string; detail: string; icon?: ReactNode; onOpen(): void; hint: string; testID?: string
  color: {border: string; fill: string; panel: string; ink: string; secondary: string; muted: string}
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} accessibilityHint={hint}
    testID={testID} onPress={onOpen}
    style={({pressed}) => ({flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: detail ? 68 : 44, borderRadius: 14,
      borderWidth: 1, borderColor: color.border, backgroundColor: pressed ? color.fill : color.panel, padding: 12})}>
    {icon}
    <View style={{flex: 1, minWidth: 0, gap: 4}}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={{color: color.ink, fontSize: 14, fontWeight: '600'}}>{title}</Text>
      {!!detail && <Text numberOfLines={2} style={{color: color.secondary, fontSize: 12}}>{detail}</Text>}
    </View>
    <Text style={{fontSize: 20, color: color.muted}} aria-hidden>›</Text>
  </Pressable>
}
