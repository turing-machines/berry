import { Ionicons } from "@expo/vector-icons"
import { useContext, type ComponentProps } from "react"
import { Modal, Pressable, Text, View, useWindowDimensions } from "react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"
import { color, themedStyles } from "./theme"

/** Where a message was pressed, in the window's own points. */
export type MenuPoint = Readonly<{ x: number; y: number }>
export type MenuAction = Readonly<{ label: string; icon: ComponentProps<typeof Ionicons>["name"]; run(): void }>

const WIDTH = 224, ROW = 44, PAD = 5, EDGE = 8, REACH = 12

/** A message's actions the way a messenger shows them: a small card by the place that was pressed, over a ground that
 * closes it on a tap. It is a Modal because the system closes one by its own back button and by Escape, and nothing
 * under one takes a touch. The card stands under the finger where there is room and over it where there is not, so a
 * reply taller than the screen still has its menu in sight. One action today: what a messenger adds beside it, a reply,
 * a forward, is another member of `actions` and no other change here. */
export const MessageMenu = ({ at, actions, onClose }: Readonly<{ at: MenuPoint; actions: readonly MenuAction[]; onClose(): void }>) => {
  const { width, height } = useWindowDimensions()
  const insets = useContext(SafeAreaInsetsContext)
  const tall = actions.length * ROW + PAD * 2
  const floor = height - (insets?.bottom ?? 0) - EDGE
  const top = at.y + REACH + tall <= floor ? at.y + REACH : Math.max((insets?.top ?? 0) + EDGE, Math.min(at.y - REACH, floor) - tall)
  const left = Math.max(EDGE, Math.min(at.x - WIDTH / 2, width - WIDTH - EDGE))
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      {/* The ground is the card's sibling, never its parent: a pressable parent is one element to a screen reader, and
        * the actions inside it could not be reached. The card comes first, so the focus a dialog is given, and a
        * screen reader's first step, land on an action; it is drawn over the ground by its own level. */}
      <View role="menu" style={[styles.menu, { top, left }]}>
        {actions.map(action => (
          <Pressable key={action.label} role="menuitem" accessibilityLabel={action.label} onPress={action.run}
            style={({ pressed }) => [styles.action, pressed && { backgroundColor: color.fill }]}>
            <Text style={styles.label}>{action.label}</Text>
            <Ionicons name={action.icon} size={18} color={color.inkSecondary} accessible={false} />
          </Pressable>
        ))}
      </View>
      <Pressable accessibilityLabel="Close menu" onPress={onClose} style={styles.ground} />
    </Modal>
  )
}

const styles = themedStyles(() => ({
  ground: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  menu: { position: "absolute", zIndex: 1, width: WIDTH, padding: PAD, borderRadius: 14, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: `0 6px 24px ${color.shadow}` },
  action: { height: ROW, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 12, borderRadius: 10 },
  label: { color: color.ink, fontSize: 15 },
}))
