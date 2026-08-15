import hljs from "highlight.js/lib/common"
import { createElement, useEffect, useState } from "react"
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { renderMarkdown } from "./prose"
import { languageOf, type Reading } from "./reading"
import { color } from "../../packages/ui/theme"

/**
 * THE DOCUMENT READER: a text-bearing block, read comfortably —
 * markdown rendered (raw one toggle away), code highlighted, plain
 * text flowing. §12.4: the READER is the glass's own instrument over
 * evidence, fed by the door's one source gesture (`face=source`) —
 * never a hardwired byte address — while the PAGE stays the door's
 * face. What a file READS AS is reading.ts's pure decision; this
 * component owns the fetch and the drawing. The heavy lifting
 * rides the one markdown pipeline (markdown.ts — markdown-it parses,
 * highlight.js colors, the shell injects the one stylesheet), never a
 * hand-rolled grammar. Web-only: platforms without a DOM fall back to
 * the file identity card at the call site.
 */
const READ_CAP = 2 * 1024 * 1024

const highlightCode = (source: string, name: string): string => {
  const language = languageOf(name)
  if (language !== undefined && hljs.getLanguage(language) !== undefined) {
    try {
      return hljs.highlight(source, { language }).value
    } catch {
      // fall through to auto-detection
    }
  }
  return hljs.highlightAuto(source).value
}

/** The editor gutter: one number per source line, same mono metrics as
 * the code beside it — the source never wraps (it scrolls), so the
 * columns stay aligned by construction. */
const gutterOf = (text: string): string => {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text
  const count = body === "" ? 1 : body.split("\n").length
  return Array.from({ length: count }, (_, at) => `${at + 1}`).join("\n")
}

const numberedSource = (text: string, name: string): React.ReactElement =>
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

type Fetched = Readonly<{ kind: "loading" }> | Readonly<{ kind: "text"; text: string; capped: boolean }> | Readonly<{ kind: "failed"; note: string }>

export const DocView = ({ uri, name, reading }: { uri: string; name: string; reading: Reading }) => {
  const [fetched, setFetched] = useState<Fetched>({ kind: "loading" })
  const [raw, setRaw] = useState(false)

  useEffect(() => {
    let alive = true
    setFetched({ kind: "loading" })
    setRaw(false)
    void (async () => {
      try {
        const response = await fetch(uri)
        if (!response.ok) throw new Error(`${response.status}`)
        const text = await response.text()
        if (!alive) return
        const capped = text.length > READ_CAP
        setFetched({ kind: "text", text: capped ? text.slice(0, READ_CAP) : text, capped })
      } catch (cause) {
        if (alive) setFetched({ kind: "failed", note: cause instanceof Error ? cause.message : String(cause) })
      }
    })()
    return () => {
      alive = false
    }
  }, [uri])

  if (Platform.OS !== "web") return null

  if (fetched.kind === "loading") {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={color.accent} />
      </View>
    )
  }
  if (fetched.kind === "failed") {
    return (
      <View style={styles.center}>
        <Text style={styles.note}>{`could not read ${name} · ${fetched.note}`}</Text>
      </View>
    )
  }

  // Prose flows; SOURCE gets the editor treatment — line numbers and
  // no wrapping, code and raw markdown alike.
  const editor = reading === "code" || (reading === "markdown" && raw)
  const body =
    reading === "markdown" && !raw
      ? createElement("div", { className: "doc", dangerouslySetInnerHTML: { __html: renderMarkdown(fetched.text) } })
      : reading === "text"
        ? createElement("div", { className: "code", style: { whiteSpace: "pre-wrap" } }, fetched.text)
        : numberedSource(fetched.text, name)

  return (
    <View style={styles.fill}>
      {reading === "markdown" && (
        <View style={styles.bar}>
          <View style={styles.modes}>
            <Pressable accessibilityLabel="rendered document" style={[styles.mode, !raw && styles.modeOn]} onPress={() => setRaw(false)}>
              <Text style={[styles.modeText, !raw && styles.modeTextOn]}>Doc</Text>
            </Pressable>
            <Pressable accessibilityLabel="raw source" style={[styles.mode, raw && styles.modeOn]} onPress={() => setRaw(true)}>
              <Text style={[styles.modeText, raw && styles.modeTextOn]}>Raw</Text>
            </Pressable>
          </View>
        </View>
      )}
      <ScrollView style={styles.fill} contentContainerStyle={editor ? styles.editorPage : styles.page}>
        {body}
        {fetched.capped && <Text style={styles.note}>{`showing the first ${Math.round(READ_CAP / 1024 / 1024)} MB — the whole file stands at its address`}</Text>}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignSelf: "stretch", backgroundColor: color.surface },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, backgroundColor: color.surface },
  note: { color: color.inkMuted, fontSize: 12, textAlign: "center", paddingVertical: 10 },
  bar: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 10, paddingTop: 8 },
  modes: { flexDirection: "row", backgroundColor: color.fill, borderRadius: 8, padding: 2, gap: 2 },
  mode: { borderRadius: 6, paddingHorizontal: 10, paddingVertical: 3 },
  modeOn: { backgroundColor: color.surface },
  modeText: { fontSize: 12, color: color.inkSecondary },
  modeTextOn: { color: color.ink, fontWeight: "600" },
  page: { padding: 16, maxWidth: 760, width: "100%", alignSelf: "center" },
  /** SOURCE is an editor pane, not a reading column: the gutter and
   * the code hug the leading edge at the pane's full width — a
   * centered capped column only buys dead gaps on both sides when the
   * pane widens (code never wraps; it scrolls). */
  editorPage: { padding: 16, width: "100%", alignSelf: "stretch" },
})
