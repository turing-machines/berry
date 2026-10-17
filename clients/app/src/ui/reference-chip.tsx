import type {ReactNode} from 'react'
import {Pressable, Text, View} from 'react-native'
import type {ResolvedStyle} from './styles.ts'
import {referenceLabels, type ReferenceStatus} from './reference-status.ts'

type Look = Pick<ResolvedStyle, 'scaled' | 'radius' | 'font'>
  & {color: Pick<ResolvedStyle['color'], 'border' | 'fill' | 'panel' | 'ink' | 'secondary' | 'muted' | 'accent' | 'danger'>}

// The state in the app's state colours: work under way is the accent, as its
// progress account in the conversation; a failure is the danger.
const tone = (status: ReferenceStatus, color: Look['color']) => status === 'working' ? color.accent : status === 'failed' ? color.danger : color.muted

// When settled work last changed, as a chat app tells a thread's last reply:
// the hour today, the day before then. Work under way changes now.
const shortTime = (at: number) => new Date(at).toDateString() === new Date().toDateString()
  ? new Date(at).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'})
  : new Date(at).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})

// The installed Gen UI catalog and the conversation's closed publications share
// this leaf. Opening belongs to the enclosing presentation host, never to model code.
// The catalog has no style context: its host passes the look it draws with.
// A card whose work is open beside the conversation is marked, as a selected
// thread is in a chat app.
export function ReferenceChip({title, detail, status, at, icon, selected = false, onOpen, hint, testID, look}: {
  title: string; detail: string; status?: ReferenceStatus | undefined; at?: number | undefined; icon?: ReactNode; selected?: boolean
  onOpen(): void; hint: string; testID?: string; look: Look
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
    aria-current={selected ? 'true' : undefined} testID={testID} onPress={onOpen}
    style={({pressed}) => ({flexDirection: 'row', gap: scaled(10), alignItems: 'center', minHeight: scaled(52), borderRadius: radius(12),
      borderWidth: 1, borderColor: selected ? color.accent : color.border, backgroundColor: pressed || selected ? color.fill : color.panel,
      paddingVertical: scaled(8), paddingHorizontal: scaled(10)})}>
    {icon}
    <View style={{flex: 1, minWidth: 0, gap: scaled(2)}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(8), minWidth: 0}}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={{flexShrink: 1, color: color.ink, fontSize: scaled(14), fontWeight: font.weight.semibold}}>{title}</Text>
        {at !== undefined && status !== 'working' && <Text testID={testID && testID + '-time'} style={{marginLeft: 'auto', color: color.muted, fontSize: scaled(12)}}>{shortTime(at)}</Text>}
      </View>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: scaled(6), minWidth: 0}}>
        {status && <View style={{width: scaled(7), height: scaled(7), borderRadius: scaled(4), backgroundColor: tone(status, color)}} />}
        {status && <Text testID={testID && testID + '-status'} numberOfLines={1}
          style={{flexShrink: 0, color: status === 'failed' ? color.danger : color.secondary, fontSize: scaled(12),
            fontWeight: status === 'failed' ? font.weight.semibold : font.weight.normal}}>{referenceLabels[status]}</Text>}
        {status && <Text style={{color: color.muted, fontSize: scaled(12)}} aria-hidden>·</Text>}
        <Text numberOfLines={1} style={{flexShrink: 1, color: color.secondary, fontSize: scaled(12)}}>{detail}</Text>
      </View>
    </View>
    <Text style={{fontSize: scaled(18), color: color.muted}} aria-hidden>›</Text>
  </Pressable>
}
