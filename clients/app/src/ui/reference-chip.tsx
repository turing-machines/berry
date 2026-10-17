import type {ReactNode} from 'react'
import {Pressable, Text, View} from 'react-native'

// The installed Gen UI catalog and the conversation's closed publications share
// this leaf. Opening belongs to the enclosing presentation host, never to model code.
export function ReferenceChip({title, detail, status, icon, onOpen, hint, testID, color}: {
  title: string; detail: string; status?: string | undefined; icon?: ReactNode; onOpen(): void; hint: string; testID?: string
  color: {border: string; fill: string; panel: string; ink: string; secondary: string; muted: string}
}) {
  // A reference with nothing to describe is its name on one quiet line, as a
  // group chat names who speaks; one with a description is a card.
  if (!detail) return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} accessibilityHint={hint}
    testID={testID} onPress={onOpen}
    style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 24, opacity: pressed ? 0.6 : 1})}>
    <Text numberOfLines={1} style={{color: color.secondary, fontSize: 12, fontWeight: '600'}}>{title}</Text>
    <Text style={{fontSize: 14, color: color.muted}} aria-hidden>›</Text>
  </Pressable>
  return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} accessibilityHint={hint}
    testID={testID} onPress={onOpen}
    style={({pressed}) => ({flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 68, borderRadius: 14,
      borderWidth: 1, borderColor: color.border, backgroundColor: pressed ? color.fill : color.panel, padding: 12})}>
    {icon}
    <View style={{flex: 1, minWidth: 0, gap: 4}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0}}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={{flexShrink: 1, color: color.ink, fontSize: 14, fontWeight: '600'}}>{title}</Text>
        {!!status && <Text testID={testID && testID + '-status'} style={{color: color.secondary, fontSize: 12}}>{status}</Text>}
      </View>
      <Text numberOfLines={2} style={{color: color.secondary, fontSize: 12}}>{detail}</Text>
    </View>
    <Text style={{fontSize: 20, color: color.muted}} aria-hidden>›</Text>
  </Pressable>
}
