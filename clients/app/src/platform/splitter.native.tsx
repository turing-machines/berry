import { useEffect, useRef } from 'react'
import { View } from 'react-native'
import { useStyle } from '../ui/style.tsx'
import type {SplitterProps} from '../ui/contracts.ts'

export function Splitter({ value, min, max, onChange, onDrag, label, pane }: SplitterProps) {
  const { color, scaled, radius } = useStyle()
  const start = useRef({ x: 0, value }), toward = pane === 'after' ? -1 : 1
  useEffect(() => () => onDrag(false), [onDrag])
  return <View accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ min, max, now: Math.round(value) }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={({ nativeEvent }) => onChange(Math.max(min, Math.min(max, value + (nativeEvent.actionName === 'increment' ? 24 : -24))))}
    onStartShouldSetResponder={() => true}
    onResponderGrant={event => { start.current = { x: event.nativeEvent.pageX, value }; onDrag(true) }}
    onResponderMove={event => onChange(Math.max(min, Math.min(max, start.current.value + toward * (event.nativeEvent.pageX - start.current.x))))}
    onResponderRelease={() => onDrag(false)} onResponderTerminate={() => onDrag(false)}
    style={{ width: scaled(8), alignItems: 'center', justifyContent: 'center', backgroundColor: color.ground }}>
    <View style={{ width: scaled(2), height: scaled(36), borderRadius: radius(2), backgroundColor: color.border }} />
  </View>
}
