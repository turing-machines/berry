import { createElement, useEffect, useState } from "react"
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { Reading } from "./reading.ts"
import { highlightCode, renderMarkdown } from "./prose.ts"
import { color } from "./theme.ts"

/**
 * THE DOCUMENT READER (the legacy's, on our door): a text-bearing
 * block read comfortably — markdown rendered with its raw source one
 * toggle away, code highlighted behind an editor gutter, plain text
 * flowing. What a file READS AS is reading.ts's pure decision; this
 * component owns the fetch and the drawing, and the heavy lifting
 * rides the one markdown pipeline (markdown.ts + prose.ts) — never a
 * hand-rolled grammar. Web-only: platforms without a DOM fall back to
 * the caller's file identity card.
 */
const READ_CAP = 2 * 1024 * 1024

type Fetched =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "text"; text: string; capped: boolean }>
  | Readonly<{ kind: "failed"; note: string }>

/** The editor gutter: one number per source line, same mono metrics as
 * the code beside it — the source never wraps (it scrolls), so the
 * columns stay aligned by construction. */
const gutterOf = (text: string): string => {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text
  const count = body === "" ? 1 : body.split("\n").length
  return Array.from({ length: count }, (_line, at) => `${at + 1}`).join("\n")
}

const NumberedSource = ({ text, name }: { text: string; name: string }) =>
  createElement(
    "div",
    { className: "codewrap" },
    createElement("div", { className: "gutter", "aria-hidden": true }, gutterOf(text)),
    createElement(
      "div",
      { className: "codepane" },
      createElement("pre", { className: "code", style: { margin: 0 } }, createElement("code", { dangerouslySetInnerHTML: { __html: highlightCode(text, name) } })),
    ),
  )

/** A bounded reading instrument over immutable Payload bytes. */
export const DocumentView = ({ uri, name, reading, size }: { uri: string; name: string; reading: Reading; size?: number }) => {
  const [fetched, setFetched] = useState<Fetched>({ kind: "loading" })
  const [raw, setRaw] = useState(false)

  useEffect(() => {
    let alive = true
    setFetched({ kind: "loading" })
    setRaw(false)
    const capped = size === undefined || size > READ_CAP
    void fetch(uri, capped ? { headers: { range: `bytes=0-${READ_CAP - 1}` } } : undefined)
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status))
        const text = await response.text()
        if (alive) setFetched({ kind: "text", text, capped: size !== undefined ? size > READ_CAP : response.status === 206 })
      })
      .catch((cause: unknown) => {
        if (alive) setFetched({ kind: "failed", note: cause instanceof Error ? cause.message : String(cause) })
      })
    return () => { alive = false }
  }, [size, uri])

  if (Platform.OS !== "web") return null
  if (fetched.kind === "loading") return <View style={styles.center}><ActivityIndicator color={color.accent} /></View>
  if (fetched.kind === "failed") return <View style={styles.center}><Text style={styles.note}>{`Could not read ${name} · ${fetched.note}`}</Text></View>

  // Prose flows in a reading column; SOURCE gets the editor treatment —
  // line numbers, highlight, no wrapping — code and raw markdown alike.
  const editor = reading === "code" || (reading === "markdown" && raw)
  const body = reading === "markdown" && !raw
    ? createElement("div", { className: "doc", dangerouslySetInnerHTML: { __html: renderMarkdown(fetched.text) } })
    : reading === "text"
      ? createElement("div", { className: "code", style: { whiteSpace: "pre-wrap" } }, fetched.text)
      : <NumberedSource text={fetched.text} name={name} />
  return (
    <View style={styles.fill}>
      {reading === "markdown" && (
        <View style={styles.bar}>
          <Pressable accessibilityLabel="rendered document" style={[styles.mode, !raw && styles.modeOn]} onPress={() => setRaw(false)}><Text style={[styles.modeText, !raw && styles.modeTextOn]}>Doc</Text></Pressable>
          <Pressable accessibilityLabel="raw source" style={[styles.mode, raw && styles.modeOn]} onPress={() => setRaw(true)}><Text style={[styles.modeText, raw && styles.modeTextOn]}>Raw</Text></Pressable>
        </View>
      )}
      <ScrollView style={styles.fill} contentContainerStyle={editor ? styles.editorPage : styles.page}>
        {body}
      </ScrollView>
      {fetched.capped && <Text style={styles.cap}>Showing the first 2 MB · Open downloads the complete file</Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0, alignSelf: "stretch", backgroundColor: color.surface },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, backgroundColor: color.surface },
  note: { color: color.inkMuted, fontSize: 12, textAlign: "center" },
  bar: { flexDirection: "row", justifyContent: "flex-end", gap: 2, padding: 8, backgroundColor: color.fill },
  mode: { borderRadius: 7, paddingHorizontal: 10, paddingVertical: 4 },
  modeOn: { backgroundColor: color.surface },
  modeText: { color: color.inkSecondary, fontSize: 12 },
  modeTextOn: { color: color.ink, fontWeight: "600" },
  page: { width: "100%", maxWidth: 760, alignSelf: "center", padding: 20 },
  /** SOURCE is an editor pane, not a reading column: the gutter and the
   * code hug the leading edge at the pane's full width — a centered
   * capped column only buys dead gaps when the pane widens. */
  editorPage: { padding: 16, width: "100%", alignSelf: "stretch" },
  cap: { color: color.inkMuted, textAlign: "center", fontSize: 11, paddingVertical: 6, paddingHorizontal: 12 },
})
