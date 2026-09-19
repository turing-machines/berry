import { useEffect, useRef, useState } from "react"
import { Image, View, type ImageProps } from "react-native"
import { clientEnvironment } from "./client-environment.native.ts"

const RETRIES = 4

/** A picture of the Cloud's is asked with the session's headers. One that fails is said in the log and asked again, a
 * little later each time: a tile asked for a moment before its bytes could be served stayed empty until the app was
 * opened anew, with nothing anywhere to say why (Android 2026-09-19). */
export function ImageView(props: ImageProps) {
  const source = props.source
  const remote = source && !Array.isArray(source) && typeof source === "object" && "uri" in source && /^https?:/.test(source.uri ?? "") ? source : undefined
  const [held, setHeld] = useState<{ uri: string; headers: Record<string, string> }>()
  const [attempt, setAttempt] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    let alive = true
    setAttempt(0)
    if (remote?.uri) void clientEnvironment.headers(remote.uri).then(headers => { if (alive) setHeld({ uri: remote.uri!, headers }) }).catch(() => {})
    return () => { alive = false; clearTimeout(timer.current) }
  }, [remote?.uri])
  if (remote && held?.uri !== remote.uri) return <View style={props.style} />
  return <Image {...props} key={attempt} source={remote ? { ...remote, headers: held!.headers } : source}
    onError={event => {
      const uri = remote?.uri ?? ""
      console.warn(`image: ${uri.split("?")[0]} ${uri.match(/address=([a-f0-9]{12})/)?.[1] ?? ""} failed (attempt ${attempt + 1}): ${event.nativeEvent.error}`)
      props.onError?.(event)
      if (!remote || attempt >= RETRIES) return
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setAttempt(attempt + 1), 500 * 2 ** attempt)
    }} />
}

/** A picture's own size. The phone carries the session in headers, so the size is asked with them, as the picture is:
 * `ImageView` here is a component of this file and has none of `Image`'s statics, and the viewer that called
 * `Image.getSize` on it ended the app (Android 2026-09-19). */
export const imageSize = async (uri: string): Promise<Readonly<{ width: number; height: number }>> => Image.getSizeWithHeaders(uri, await clientEnvironment.headers(uri))
