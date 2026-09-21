import { Pressable, Text, View } from "react-native"
import { usePresentationSnapshot, useWorkspacePresentation } from "./presentation-context.tsx"
import { color, themedStyles } from "./theme"

const examples = [
  { title: "Write a message", detail: "Find the right words", prompt: "Help me write a friendly message. Ask me who it’s for and what I want to say." },
  { title: "Make a plan", detail: "Turn an idea into clear steps", prompt: "Help me make a simple plan. Ask me what I want to get done and how much time I have." },
  { title: "Explain something", detail: "Make a tricky topic easier", prompt: "Explain something to me in plain English, with an example. Ask me what I’d like to understand." },
] as const

export function FirstSession() {
  const store = useWorkspacePresentation()
  const state = usePresentationSnapshot(store)
  const canChoose = state.ready && !state.locked && !state.draft.text && !state.draft.attachments.length
  return <View style={styles.welcome}>
    <Text accessibilityRole="header" style={styles.title}>Your agent is ready.</Text>
    <Text style={styles.words}>What would you like help with? Start with an idea below, or write your own message.</Text>
    <View style={styles.examples}>{examples.map(example => <Pressable key={example.title} accessibilityRole="button"
      accessibilityLabel={example.title} accessibilityHint="Adds an example to your message so you can edit it before sending."
      disabled={!canChoose} onPress={() => {
        const current = store?.snapshot()
        if (current?.ready && !current.locked && !current.draft.text && !current.draft.attachments.length) store?.draft({ ...current.draft, text: example.prompt })
      }} style={[styles.example, !canChoose && styles.disabled]}>
      <Text style={styles.exampleTitle}>{example.title}</Text><Text style={styles.detail}>{example.detail}</Text>
    </Pressable>)}</View>
    <Text style={styles.hint}>You can edit the message before sending it.</Text>
  </View>
}

const styles = themedStyles(() => ({
  welcome: { paddingTop: 28, paddingBottom: 12, gap: 16 },
  title: { color: color.ink, fontSize: 26, fontWeight: "600", textAlign: "center" },
  words: { color: color.inkSecondary, fontSize: 15, lineHeight: 22, textAlign: "center" },
  examples: { gap: 10 },
  example: { paddingHorizontal: 18, paddingVertical: 14, borderRadius: 14, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface, gap: 4 },
  exampleTitle: { color: color.ink, fontSize: 15, fontWeight: "600" },
  detail: { color: color.inkMuted, fontSize: 13 },
  hint: { color: color.inkMuted, fontSize: 12, textAlign: "center" },
  disabled: { opacity: 0.5 },
}))
