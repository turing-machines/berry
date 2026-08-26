import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { WireMemoryEntry } from "../../../server/wire.ts"
import type { Api } from "./api.ts"
import type { TreeChild } from "./entry.ts"
import { entryOfBlock } from "./entry.ts"
import { color, font } from "./theme.ts"

type Node = TreeChild & Readonly<{ entry?: WireMemoryEntry; open?: boolean; fault?: string }>

/** A lazy graph browser: only the expanded edge is read; no filesystem mirror
 * or recursive client cache becomes another account of the Tree. */
export const TreeView = ({ children, api, nested = false }: { children: readonly TreeChild[]; api: Api; nested?: boolean }) => {
  const [nodes, setNodes] = useState<readonly Node[]>(children)

  const act = (node: Node): void => {
    if (node.entry?.kind === "block" && node.entry.block.body.kind === "bytes") {
      void Linking.openURL(api.payloadUrl(node.block))
      return
    }
    if (node.entry !== undefined) {
      setNodes((held) => held.map((item) => item.block === node.block ? { ...item, open: item.open !== true } : item))
      return
    }
    setNodes((held) => held.map((item) => item.block === node.block ? { ...item, open: true } : item))
    void api.memory(node.block)
      .then((entry) => setNodes((held) => held.map((item) => item.block === node.block ? { ...item, entry, open: true } : item)))
      .catch((cause: unknown) => setNodes((held) => held.map((item) => item.block === node.block ? { ...item, fault: cause instanceof Error ? cause.message : String(cause), open: false } : item)))
  }

  const list = (
    <View style={styles.list}>
      {nodes.map((node) => {
        const block = node.entry?.kind === "block" ? node.entry.block : undefined
        const entry = block === undefined ? undefined : entryOfBlock(block, node.name, { payload: api.payloadUrl, bundle: api.bundleUrl })
        const nested = entry?.kind === "tree" ? entry.children : undefined
        const bytes = entry !== undefined && entry.kind !== "tree"
        return (
          <View key={`${node.name}:${node.block}`} style={styles.node}>
            <Pressable style={styles.row} onPress={() => act(node)}>
              {node.open === true && node.entry === undefined ? <ActivityIndicator size={14} color={color.inkMuted} /> : <Ionicons name={bytes ? "document-outline" : nested !== undefined ? node.open === true ? "folder-open-outline" : "folder-outline" : "cube-outline"} size={17} color={color.inkSecondary} />}
              <Text style={styles.name} numberOfLines={1}>{node.name}</Text>
              {entry !== undefined && <Text style={styles.meta} numberOfLines={1}>{entry.meta}</Text>}
            </Pressable>
            {node.fault !== undefined && <Text style={styles.fault}>{node.fault}</Text>}
            {node.open === true && nested !== undefined && <View style={styles.branch}><TreeView key={node.block} children={nested} api={api} nested /></View>}
            {node.open === true && node.entry?.kind === "blob" && <Text style={styles.meta}>{`${node.entry.size} B · blob`}</Text>}
          </View>
        )
      })}
    </View>
  )
  return nested ? list : <ScrollView style={styles.fill}>{list}</ScrollView>
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0, alignSelf: "stretch" },
  list: { padding: 12, gap: 2 },
  node: { minWidth: 0 },
  row: { minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 34, paddingHorizontal: 8, borderRadius: 8 },
  name: { flex: 1, minWidth: 0, color: color.ink, fontSize: 13 },
  meta: { color: color.inkMuted, fontFamily: font.mono, fontSize: 10 },
  branch: { minHeight: 40, marginLeft: 16, borderLeftWidth: 1, borderLeftColor: color.border },
  fault: { color: color.danger, fontSize: 10, paddingLeft: 32 },
})
