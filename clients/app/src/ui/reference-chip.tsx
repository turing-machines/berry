import type {ReactNode} from 'react'
import {Pressable, Text, View} from 'react-native'
import type {ResolvedStyle} from './styles.ts'

// The installed Gen UI catalog and the conversation's closed publications share
// this leaf. Opening belongs to the enclosing presentation host, never to model code.
// The catalog has no style context: its host passes the look it draws with.
export function ReferenceChip({title, detail, status, icon, onOpen, hint, testID, look}: {
  title: string; detail: string; status?: string | undefined; icon?: ReactNode; onOpen(): void; hint: string; testID?: string
  look: Pick<ResolvedStyle, 'scaled' | 'radius' | 'font'> & {color: Pick<ResolvedStyle['color'], 'border' | 'fill' | 'panel' | 'ink' | 'secondary' | 'muted'>}
}) {
  const {color, scaled, radius, font} = look
  // A reference with nothing to describe is its name on one quiet line, as a
  // group chat names who speaks; one with a description is a card.
  if (!detail) return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} accessibilityHint={hint}
    testID={testID} onPress={onOpen}
    style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', gap: scaled(4), alignSelf: 'flex-start', minHeight: scaled(24), opacity: pressed ? 0.6 : 1})}>
    <Text numberOfLines={1} style={{color: color.secondary, fontSize: scaled(12), fontWeight: font.weight.semibold}}>{title}</Text>
    <Text style={{fontSize: scaled(14), color: color.muted}} aria-hidden>›</Text>
  </Pressable>
  return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} accessibilityHint={hint}
    testID={testID} onPress={onOpen}
    style={({pressed}) => ({flexDirection: 'row', gap: scaled(12), alignItems: 'center', minHeight: scaled(68), borderRadius: radius(14),
      borderWidth: 1, borderColor: color.border, backgroundColor: pressed ? color.fill : color.panel, padding: scaled(12)})}>
    {icon}
    <View style={{flex: 1, minWidth: 0, gap: scaled(4)}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(8), minWidth: 0}}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={{flexShrink: 1, color: color.ink, fontSize: scaled(14), fontWeight: font.weight.semibold}}>{title}</Text>
        {!!status && <Text testID={testID && testID + '-status'} style={{color: color.secondary, fontSize: scaled(12)}}>{status}</Text>}
      </View>
      <Text numberOfLines={2} style={{color: color.secondary, fontSize: scaled(12)}}>{detail}</Text>
    </View>
    <Text style={{fontSize: scaled(20), color: color.muted}} aria-hidden>›</Text>
  </Pressable>
}
