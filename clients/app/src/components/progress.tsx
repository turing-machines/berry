import { useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { useTheme } from '../ui/theme.tsx'

// Lines of work reported through the conversation's port, grouped as one running
// account instead of a bubble per line. The latest lines are visible; earlier
// ones unfold on request. The lines are retained as reported. Before the first
// line, the account is only its working indicator.
export function Progress({ lines, working }: { lines: readonly string[]; working: boolean }) {
  const { color } = useTheme()
  const [open, setOpen] = useState(false)
  const shown = open ? lines : lines.slice(-3)
  const hidden = lines.length - shown.length
  return <View accessibilityLabel="Progress" style={{ alignSelf: 'stretch', borderLeftWidth: 2, borderLeftColor: color.faint, paddingLeft: 12, paddingVertical: 4, gap: 4 }}>
    {hidden > 0 && <Pressable accessibilityRole="button" onPress={() => setOpen(true)}>
      <Text style={{ color: color.muted, fontSize: 12 }}>{hidden} earlier {hidden === 1 ? 'step' : 'steps'}</Text>
    </Pressable>}
    {shown.map((line, index) => <Text key={index} selectable style={{ color: color.secondary, fontSize: 13, lineHeight: 19 }}>{line}</Text>)}
    {open && lines.length > 3 && <Pressable accessibilityRole="button" onPress={() => setOpen(false)}>
      <Text style={{ color: color.muted, fontSize: 12 }}>Show less</Text>
    </Pressable>}
    {working && <View accessibilityLabel="Working" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 20 }}>
      <ActivityIndicator size={12} color={color.muted} /><Text style={{ color: color.muted, fontSize: 12 }}>Working…</Text>
    </View>}
  </View>
}
