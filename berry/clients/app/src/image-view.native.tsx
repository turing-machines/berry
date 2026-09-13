import { useEffect, useState } from "react"
import { Image, View, type ImageProps } from "react-native"
import { clientEnvironment } from "./client-environment.native.ts"

export function ImageView(props: ImageProps) {
  const source = props.source
  const remote = source && !Array.isArray(source) && typeof source === "object" && "uri" in source && source.uri?.startsWith("https:") ? source : undefined
  const [held, setHeld] = useState<{ uri: string; headers: Record<string, string> }>()
  useEffect(() => {
    let alive = true
    if (remote?.uri) void clientEnvironment.headers(remote.uri).then(headers => { if (alive) setHeld({ uri: remote.uri!, headers }) }).catch(() => {})
    return () => { alive = false }
  }, [remote?.uri])
  if (remote && held?.uri !== remote.uri) return <View style={props.style} />
  return <Image {...props} source={remote ? { ...remote, headers: held!.headers } : source} />
}
