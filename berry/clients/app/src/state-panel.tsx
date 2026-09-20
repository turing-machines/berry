import { ScrollView, Text, View } from "react-native"
import { useEffect, useState } from "react"
import type { WireContext } from "../../../server/wire.ts"
import { errorMessage } from "../../../utils/errors.cjs"
import { color, font, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"

const Field = ({ name, value }: Readonly<{ name: string; value: string }>) => (
  <View style={styles.field}>
    <Text style={styles.name}>{name}</Text>
    <Text selectable style={styles.value}>{value}</Text>
  </View>
)

export const StatePanel = ({ machine }: Readonly<{ machine: MachineHandle }>) => {
  const [context, setContext] = useState<WireContext>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let current = true
    void machine.compile().then(value => { if (current) { setContext(value); setError(undefined) } }, fault => { if (current) { setContext(undefined); setError(errorMessage(fault)) } })
    return () => { current = false }
  }, [machine.compile, machine.head])
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Text style={styles.section}>MACHINE</Text>
      <Field name="head" value={machine.head || "—"} />
      <Field name="state" value={machine.busy ? "working" : machine.status} />
      <Field name="model" value={machine.currentModel ?? "—"} />
      {machine.failure !== undefined && <Field name="execution failure" value={machine.failure} />}
      {machine.error !== undefined && <Field name={`${machine.error.kind} error`} value={machine.error.message} />}
      {error !== undefined && <Field name="context error" value={error} />}
      {context !== undefined && (
        <>
          <Text style={styles.section}>CONTEXT</Text>
          <Field name="messages" value={String(Math.max(0, context.messages.length - 1))} />
          <Field name="addresses" value={String(context.addresses.length)} />
          <Text style={styles.section}>TOOLS</Text>
          {context.tools.map((tool) => (
            <View key={tool.name} style={styles.tool}>
              <Text style={styles.toolName}>{tool.name}</Text>
              <Text style={styles.toolDescription}>{tool.description}</Text>
            </View>
          ))}
        </>
      )}
    </ScrollView>
  )
}

const styles = themedStyles(() => ({
  body: { paddingHorizontal: 14, paddingVertical: 12, gap: 10 },
  section: { color: color.inkSection, fontSize: 10, fontWeight: "700", letterSpacing: 0.9, marginTop: 5 },
  field: { gap: 3 },
  name: { color: color.inkMuted, fontSize: 10 },
  value: { color: color.ink, fontFamily: font.mono, fontSize: 11, lineHeight: 16 },
  tool: { gap: 2, paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: color.border },
  toolName: { color: color.ink, fontFamily: font.mono, fontSize: 11, fontWeight: "600" },
  toolDescription: { color: color.inkMuted, fontSize: 11, lineHeight: 15 },
}))
