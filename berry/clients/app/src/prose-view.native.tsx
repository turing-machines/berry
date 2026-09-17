import { useEffect, useMemo, useState } from "react"
import { Linking } from "react-native"
import { WebView } from "react-native-webview"
import { encodeBase64 } from "../../../utils/base64.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { clientEnvironment, cloudOrigin } from "./client-environment.native.ts"
import { PROSE_CSS } from "./prose.ts"
import { themeCss, tokensOf } from "./palette.ts"
import { color } from "./theme"
import type { ProseProps } from "./prose-view"

/** The same sanitized Markdown HTML, without script or account authority from model text. */
export function ProseView({ html, onOpen, onAttachment }: ProseProps) {
  const [height, setHeight] = useState(80)
  const [images, setImages] = useState<ReadonlyMap<string, string>>(new Map())
  useEffect(() => {
    const controller = new AbortController()
    const urls = [...new Set([...html.matchAll(/<img[^>]*src="([^"]+)"/g)].map(match => match[1]!).filter(uri => uri.startsWith(`${cloudOrigin}/data?`)))].slice(0, 16)
    void (async () => {
      const loaded = new Map<string, string>()
      let bytes = 0
      images: for (const uri of urls) {
        const response = await clientEnvironment.request(uri, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) })
        if (!response.ok || !response.body) continue
        const reader = response.body.getReader(), chunks: Uint8Array[] = []
        let size = 0
        try {
          for (;;) {
            const chunk = await reader.read()
            if (chunk.done) break
            bytes += chunk.value.length; size += chunk.value.length
            if (bytes > 8 * 1024 * 1024) break images
            chunks.push(chunk.value)
          }
        } finally { await reader.cancel() }
        const data = new Uint8Array(size)
        let at = 0
        for (const chunk of chunks) { data.set(chunk, at); at += chunk.length }
        const type = response.headers.get("content-type")?.split(";")[0] ?? ""
        if (/^image\/(png|jpeg|webp|gif|bmp)$/.test(type)) loaded.set(uri, `data:${type};base64,${encodeBase64(data)}`)
      }
      if (!controller.signal.aborted) setImages(loaded)
    })().catch(() => {})
    return () => controller.abort()
  }, [html])
  const source = useMemo(() => {
    let content = html
    for (const [uri, data] of images) content = content.replaceAll(`src="${uri}"`, `src="${data}"`)
    return { html: `<!doctype html><html data-theme="${color.ink === tokensOf("dark").ink ? "dark" : "light"}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeCss()}${PROSE_CSS}html,body{margin:0;background:transparent}body{color:${color.ink}}.doc{color:${color.ink}}</style></head><body><div class="doc">${content}</div><script>
const send=value=>window.ReactNativeWebView.postMessage(JSON.stringify(value));
new ResizeObserver(()=>send({height:Math.ceil(document.body.getBoundingClientRect().height)})).observe(document.body);
document.addEventListener('click',event=>{const link=event.target.closest('a,[data-screen],[data-recording],[data-session],[data-media]');if(!link)return;event.preventDefault();send({screen:link.getAttribute('data-screen'),recording:link.getAttribute('data-recording'),session:link.getAttribute('data-session'),media:link.getAttribute('data-media'),href:link.getAttribute('href')})});
</script></body></html>` }
  }, [html, images, color.ink])
  return <WebView source={source} style={{ height, backgroundColor: "transparent" }} scrollEnabled={false}
    allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} mixedContentMode="never"
    originWhitelist={["about:blank"]} onShouldStartLoadWithRequest={request => request.url === "about:blank"}
    onMessage={event => {
      try {
        const value = parseJson(event.nativeEvent.data) as { height?: number; screen?: string; recording?: string; session?: string; media?: string; href?: string }
        if (Number.isFinite(value.height) && value.height! > 0 && value.height! <= 100_000) setHeight(value.height!)
        else if (value.screen && /^[a-f0-9]{12,64}$/.test(value.screen)) onOpen?.({ kind: "screen", address: value.screen })
        else if (value.recording && /^[a-f0-9]{12,64}$/.test(value.recording)) onOpen?.({ kind: "recording", address: value.recording })
        else if (value.session && /^[a-f0-9]{12,64}$/.test(value.session)) onOpen?.({ kind: "session", address: value.session })
        else if (value.media && /^[a-f0-9]{64}$/.test(value.media)) onAttachment?.(value.media)
        else if (value.href && /^https?:\/\//.test(value.href)) void Linking.openURL(value.href)
      } catch { /* Only the bounded presentation bridge is accepted. */ }
    }} />
}
