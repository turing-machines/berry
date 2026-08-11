import hljs from "highlight.js/lib/common"
import MarkdownIt from "markdown-it"
import { createElement, useEffect, useState } from "react"
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { languageOf, type Reading } from "./reading"
import { color, font } from "./theme"

/**
 * THE DOCUMENT READER: a text-bearing block, read comfortably —
 * markdown rendered (raw one toggle away), code highlighted, plain
 * text flowing. What a file READS AS is reading.ts's pure decision;
 * this component owns the fetch and the drawing. The heavy lifting
 * rides proven libraries — markdown-it parses, highlight.js colors —
 * never a hand-rolled grammar. Web-only: platforms without a DOM fall
 * back to the file identity card at the call site.
 */
const READ_CAP = 2 * 1024 * 1024

const markdown = new MarkdownIt({
  linkify: true,
  highlight: (source, language): string => {
    if (language !== "" && hljs.getLanguage(language) !== undefined) {
      try {
        return hljs.highlight(source, { language }).value
      } catch {
        return ""
      }
    }
    return ""
  },
})

/** The reader's typography and the highlight palette (github theme
 * values from highlight.js, stated once) — scoped under .doc so the
 * page around it stays untouched. */
const DOC_CSS = `
.doc { font: 15px/1.6 -apple-system, "Segoe UI", Roboto, sans-serif; color: ${color.ink}; word-wrap: break-word; }
.doc h1, .doc h2, .doc h3, .doc h4 { line-height: 1.3; margin: 1.2em 0 0.5em; font-weight: 650; }
.doc h1 { font-size: 1.6em; } .doc h2 { font-size: 1.35em; } .doc h3 { font-size: 1.15em; }
.doc p, .doc ul, .doc ol { margin: 0.5em 0; }
.doc ul, .doc ol { padding-left: 1.5em; }
.doc a { color: ${color.accent}; text-decoration: none; }
.doc blockquote { margin: 0.6em 0; padding: 0.1em 1em; border-left: 3px solid ${color.border}; color: ${color.inkSecondary}; }
.doc code { font-family: ${String(font.mono)}; font-size: 0.9em; background: ${color.fill}; border-radius: 4px; padding: 0.1em 0.35em; }
.doc pre { background: ${color.fill}; border-radius: 10px; padding: 12px; overflow-x: auto; }
.doc pre code { background: none; padding: 0; font-size: 12.5px; line-height: 1.55; }
.doc table { border-collapse: collapse; margin: 0.6em 0; }
.doc th, .doc td { border: 1px solid ${color.border}; padding: 4px 10px; }
.doc img { max-width: 100%; }
.doc hr { border: none; border-top: 1px solid ${color.border}; margin: 1em 0; }
.code { font-family: ${String(font.mono)}; font-size: 12.5px; line-height: 1.55; color: ${color.ink}; white-space: pre; }
.codewrap { display: flex; align-items: flex-start; }
.gutter { font-family: ${String(font.mono)}; font-size: 12.5px; line-height: 1.55; color: ${color.inkFaint}; text-align: right; white-space: pre; user-select: none; padding-right: 10px; margin-right: 12px; border-right: 1px solid ${color.border}; flex-shrink: 0; }
.codepane { flex: 1; overflow-x: auto; min-width: 0; }
.hljs-comment,.hljs-quote{color:#6a737d}
.hljs-keyword,.hljs-selector-tag{color:#d73a49}
.hljs-string,.hljs-attr,.hljs-template-tag{color:#032f62}
.hljs-number,.hljs-literal,.hljs-symbol,.hljs-bullet,.hljs-meta{color:#005cc5}
.hljs-title,.hljs-function,.hljs-section,.hljs-name{color:#6f42c1}
.hljs-type,.hljs-class,.hljs-built_in{color:#e36209}
.hljs-emphasis{font-style:italic}
.hljs-strong{font-weight:600}
.hljs-addition{color:#22863a;background:#f0fff4}
.hljs-deletion{color:#b31d28;background:#ffeef0}
`

/** The dark code palette follows the SAME three-state resolution as
 * the tokens (palette.ts): the system's media query decides unless the
 * shell pins `data-theme` — a pinned light once kept the pale dark
 * colors on a white page and the code sank into the background. */
const HLJS_DARK_RULES: readonly (readonly [string, string])[] = [
  [".hljs-comment,.hljs-quote", "color:#8b949e"],
  [".hljs-keyword,.hljs-selector-tag", "color:#ff7b72"],
  [".hljs-string,.hljs-attr,.hljs-template-tag", "color:#a5d6ff"],
  [".hljs-number,.hljs-literal,.hljs-symbol,.hljs-bullet,.hljs-meta", "color:#79c0ff"],
  [".hljs-title,.hljs-function,.hljs-section,.hljs-name", "color:#d2a8ff"],
  [".hljs-type,.hljs-class,.hljs-built_in", "color:#ffa657"],
  [".hljs-addition", "color:#aff5b4;background:#033a16"],
  [".hljs-deletion", "color:#ffdcd7;background:#67060c"],
]

const scopedDarkCode = (scope: string): string =>
  HLJS_DARK_RULES.map(
    ([selectors, declaration]) =>
      `${selectors
        .split(",")
        .map((selector) => `${scope} ${selector}`)
        .join(",")}{${declaration}}`,
  ).join("\n")

const CODE_THEME_CSS = `${scopedDarkCode(':root[data-theme="dark"]')}\n@media (prefers-color-scheme: dark){\n${scopedDarkCode(':root:not([data-theme="light"])')}\n}`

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
  const body =
    reading === "markdown" && !raw
      ? createElement("div", { className: "doc", dangerouslySetInnerHTML: { __html: markdown.render(fetched.text) } })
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
      <ScrollView style={styles.fill} contentContainerStyle={styles.page}>
        {createElement("style", null, `${DOC_CSS}\n${CODE_THEME_CSS}`)}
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
})
