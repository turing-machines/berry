import { useMemo, useState } from "react"
import { Pressable, View, Text } from "react-native"
import { DocumentFrame } from "./document-frame"
import { ContentViewer } from "./content-viewer"
import { diagramDocument } from "./diagram-document.ts"
import { useScheme } from "./scheme"
import { color } from "./theme"

export function Diagram({ source }: Readonly<{ source: string }>) {
  const [opened, setOpened] = useState(false)
  const scheme = useScheme()
  const preview = useMemo(() => diagramDocument(source, false, scheme), [source, scheme])
  const full = useMemo(() => opened ? diagramDocument(source, true, scheme) : "", [source, opened, scheme])
  return <>
    <View style={{ width: 520, maxWidth: "100%", height: 260, marginVertical: 8, overflow: "hidden", borderRadius: 12, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border }}>
      <DocumentFrame html={preview} title="Diagram preview" />
      <Pressable accessibilityRole="button" accessibilityLabel="Open diagram" onPress={() => setOpened(true)} style={{ position: "absolute", inset: 0, justifyContent: "flex-end", alignItems: "flex-end", padding: 10 }}>
        <Text style={{ backgroundColor: color.surface, color: color.ink, padding: 6, borderRadius: 6 }}>Open diagram</Text>
      </Pressable>
    </View>
    {opened && <ContentViewer title="Diagram" onClose={() => setOpened(false)}><DocumentFrame html={full} title="Diagram" /></ContentViewer>}
  </>
}
