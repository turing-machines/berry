import { useEffect, useRef } from "react"
import { Animated, Text, View } from "react-native"
import { color, themedStyles } from "./theme"

const Dot = ({ delay }: Readonly<{ delay: number }>) => {
  const rise = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.delay(delay),
      Animated.timing(rise, { toValue: 1, duration: 260, useNativeDriver: false }),
      Animated.timing(rise, { toValue: 0, duration: 260, useNativeDriver: false }),
      Animated.delay(560 - delay),
    ]))
    loop.start()
    return () => loop.stop()
  }, [delay, rise])
  return <Animated.View style={[styles.dot, {
    opacity: rise.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
    transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [0, -4] }) }],
  }]} />
}

/** The machine is composing: a messenger's typing bubble, with what it is doing in a word or two. */
export const Typing = ({ label }: Readonly<{ label: string }>) => (
  <View style={styles.row} accessibilityLiveRegion="polite">
    <View style={styles.bubble} accessibilityLabel="Berry is typing">{[0, 160, 320].map(delay => <Dot key={delay} delay={delay} />)}</View>
    <Text style={styles.label}>{label}</Text>
  </View>
)

const styles = themedStyles(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 10, alignSelf: "flex-start", marginTop: 2 },
  bubble: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 14, paddingVertical: 13, borderRadius: 16, borderBottomLeftRadius: 4, backgroundColor: color.fill },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.inkMuted },
  label: { color: color.inkMuted, fontSize: 12 },
}))
