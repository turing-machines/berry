import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Linking, View, useWindowDimensions } from "react-native"
import { WebView } from "react-native-webview"
import { encodeBase64 } from "../../../utils/base64.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { clientEnvironment, cloudOrigin } from "./client-environment.native.ts"
import { PROSE_CSS } from "./prose.ts"
import { themeCss, tokensOf } from "./palette.ts"
import { color } from "./theme"
import type { ProseProps } from "./prose-view"
import { useWorkspacePresentation } from "./presentation-context"
import { ContentLayout } from "./content-layout"

/** The same sanitized Markdown HTML, without script or account authority from model text. A web view has no width of
 * its own, and a bubble takes the width of what it holds, so the two left to each other settle on nothing: a bubble a
 * padding wide with its words a letter to a line (Android 2026-09-19). The page measures the words as they would run
 * unwrapped, and a frame takes that width, bounded by the room the bubble has, and the page's height. The frame holds
 * the size because the web view cannot: its `style` reaches an inner view under a container of its own that flexes,
 * which stood 400 points tall around one line of 26. */
export function ProseContent({ html, onOpen, onAttachment, onHold }: ProseProps) {
  const presentation = useWorkspacePresentation()
  const viewport = useWindowDimensions()
  const measurement = `${viewport.width}/${viewport.fontScale}/${html}`
  const [size, setSize] = useState(() => presentation?.proseSize(measurement))
  const measuring = useContext(ContentLayout)
  const measured = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    if (size !== undefined) return
    measured.current = measuring?.()
    return () => { measured.current?.(); measured.current = undefined }
  }, [measuring, size !== undefined])
  const frame = useRef<View>(null)
  // A message's words answer a long press with the message's menu, the way a messenger does, so the page gives up its
  // own answer to the same press, the selection of a word: the engine selects before the page hears of the press, and
  // both would stand at once. A document in the viewer has no menu and keeps its selection.
  const menu = onHold !== undefined
  const [images, setImages] = useState<ReadonlyMap<string, string>>(new Map())
  useEffect(() => {
    const controller = new AbortController()
    const urls = [...new Set([...html.matchAll(/<img[^>]*src="([^"]+)"/g)].map(match => match[1]!).filter(uri => uri.startsWith(`${cloudOrigin}/data?`)))].slice(0, 16)
    if (urls.length === 0) return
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
    return { html: `<!doctype html><html data-theme="${color.ink === tokensOf("dark").ink ? "dark" : "light"}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeCss()}${PROSE_CSS}html,body{margin:0;background:transparent}body{color:${color.ink}}.doc{color:${color.ink}}${menu ? "body{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}" : ""}</style></head><body><div class="doc">${content}</div><script>
const send=value=>window.ReactNativeWebView.postMessage(JSON.stringify(value));
const doc=document.querySelector('.doc');
const measure=()=>{doc.style.position='absolute';doc.style.width='max-content';const width=Math.ceil(doc.getBoundingClientRect().width)+1;doc.style.position='';doc.style.width='';send({width,height:Math.ceil(document.body.getBoundingClientRect().height)})};
new ResizeObserver(measure).observe(document.body);
let timer,pressed=false,from;
document.addEventListener('click',event=>{if(pressed){pressed=false;event.preventDefault();return}const link=event.target.closest('a,[data-screen],[data-recording],[data-session],[data-media]');if(!link)return;event.preventDefault();send({screen:link.getAttribute('data-screen'),recording:link.getAttribute('data-recording'),session:link.getAttribute('data-session'),media:link.getAttribute('data-media'),href:link.getAttribute('href')})});
${menu ? `document.addEventListener('touchstart',event=>{pressed=false;clearTimeout(timer);if(event.touches.length!==1||event.target.closest('img,video'))return;from=[event.touches[0].clientX,event.touches[0].clientY];timer=setTimeout(()=>{pressed=true;send({press:from})},500)},{passive:true});
document.addEventListener('touchmove',event=>{const touch=event.touches[0];if(!from||!touch||Math.hypot(touch.clientX-from[0],touch.clientY-from[1])>10)clearTimeout(timer)},{passive:true});
for(const end of['touchend','touchcancel'])document.addEventListener(end,()=>clearTimeout(timer),{passive:true});` : ""}
</script></body></html>` }
  }, [html, images, color.ink, menu])
  return <View ref={frame} collapsable={false} style={{ width: size?.width ?? 10_000, maxWidth: "100%", height: size?.height ?? 80, overflow: "hidden" }}><WebView source={source} style={{ flex: 1, backgroundColor: "transparent" }} scrollEnabled={false}
    allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} mixedContentMode="never"
    originWhitelist={["about:blank"]} onShouldStartLoadWithRequest={request => request.url === "about:blank"}
    onError={() => measured.current?.()}
    onMessage={event => {
      try {
        const value = parseJson(event.nativeEvent.data) as { width?: number; height?: number; screen?: string; recording?: string; session?: string; media?: string; href?: string; press?: unknown }
        // A long press is a signal and a place: two numbers held to the frame, and nothing of the page's words.
        if (Array.isArray(value.press)) {
          const [x, y] = value.press as readonly unknown[]
          if (size === undefined || typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return
          const within = { x: Math.min(Math.max(x, 0), size.width), y: Math.min(Math.max(y, 0), size.height) }
          frame.current?.measureInWindow((left, top) => onHold?.({ x: left + within.x, y: top + within.y }))
        }
        else if (Number.isFinite(value.height) && value.height! > 0 && value.height! <= 100_000 && Number.isFinite(value.width) && value.width! > 0) {
          const next = { width: Math.min(value.width!, 10_000), height: value.height! }
          presentation?.proseSize(measurement, next)
          measured.current?.()
          setSize(held => held?.width === next.width && held.height === next.height ? held : next)
        }
        else if (value.screen && /^[a-f0-9]{12,64}$/.test(value.screen)) onOpen?.({ kind: "screen", address: value.screen })
        else if (value.recording && /^[a-f0-9]{12,64}$/.test(value.recording)) onOpen?.({ kind: "recording", address: value.recording })
        else if (value.session && /^[a-f0-9]{12,64}$/.test(value.session)) onOpen?.({ kind: "session", address: value.session })
        else if (value.media && /^[a-f0-9]{64}$/.test(value.media)) onAttachment?.(value.media)
        else if (value.href && /^https?:\/\//.test(value.href)) void Linking.openURL(value.href)
      } catch { /* Only the bounded presentation bridge is accepted. */ }
    }} /></View>
}
