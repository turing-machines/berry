import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useTheme } from '../ui/theme.tsx'

// Lines of work reported through the conversation's port, grouped as one account
// instead of a bubble per line; the lines are retained as reported. While the
// work runs, the account is the assistant's reply in the making: the latest line
// is the current step, earlier lines are steps done, and the time it has worked
// shows that it is alive. Finished work stays as a quiet list above the answer.
export function Progress({ lines, working, since }: { lines: readonly string[]; working: boolean; since?: number | undefined }) {
  const { color } = useTheme()
  const [open, setOpen] = useState(false)
  const minutes = useMinutesSince(working ? since : undefined)
  const shown = open ? lines : lines.slice(working ? -4 : -3)
  const hidden = lines.length - shown.length
  const earlier = hidden > 0 && <Pressable accessibilityRole="button" onPress={() => setOpen(value => !value)}>
    <Text style={{ color: color.muted, fontSize: 12 }}>{open ? 'Show less' : `${hidden} earlier ${hidden === 1 ? 'step' : 'steps'}`}</Text>
  </Pressable>
  if (!working) return <View accessibilityLabel="Progress" style={{ alignSelf: 'stretch', borderLeftWidth: 2, borderLeftColor: color.faint, paddingLeft: 12, paddingVertical: 4, gap: 4 }}>
    {earlier}
    {shown.map((line, index) => <Text key={index} selectable style={{ color: color.secondary, fontSize: 13, lineHeight: 19 }}>{line}</Text>)}
  </View>
  const done = shown.slice(0, -1), current = shown.at(-1)
  return <View accessibilityLabel="Progress" style={{ alignSelf: 'flex-start', maxWidth: '100%', gap: 8, borderRadius: 18, borderBottomLeftRadius: 5,
    paddingHorizontal: 14, paddingVertical: 11, backgroundColor: color.bubbleIn }}>
    {earlier}
    {done.map((line, index) => <View key={index} style={{ flexDirection: 'row', gap: 9, alignItems: 'flex-start' }}>
      <Ionicons name="checkmark" size={15} color={color.muted} style={{ marginTop: 2 }} />
      <Text selectable style={{ flexShrink: 1, color: color.secondary, fontSize: 14, lineHeight: 20 }}>{line}</Text>
    </View>)}
    <View accessibilityLabel="Working" style={{ flexDirection: 'row', gap: 9, alignItems: 'flex-start' }}>
      <ActivityIndicator size={15} color={color.accent} style={{ marginTop: 2 }} />
      <Text selectable style={{ flexShrink: 1, color: color.ink, fontSize: 15, lineHeight: 21 }}>{current ?? 'Working on it…'}</Text>
    </View>
    {minutes !== undefined && minutes >= 1 && <Text style={{ color: color.muted, fontSize: 12, paddingLeft: 24 }}>
      {`Working for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`}</Text>}
  </View>
}

function useMinutesSince(since: number | undefined) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (since === undefined) return
    const timer = setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(timer)
  }, [since])
  return since === undefined ? undefined : Math.floor(Math.max(0, now - since) / 60000)
}
