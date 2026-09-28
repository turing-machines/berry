// Inspect actual OpenRouter message parts, not prose mentioning data:image.
// This is an evaluation witness for the selected serving route.
type Prepared = Readonly<{ body?: Readonly<{ messages?: readonly Readonly<{ role?: string; content: unknown }>[] }> }>
export function imageInputs(prepared: Prepared): readonly Readonly<{ mediaType: string; raw: string }>[] {
  return (prepared?.body?.messages ?? []).flatMap(message => Array.isArray(message.content)
    ? message.content.flatMap(part => {
      if (part.type !== 'image_url' || typeof part.image_url?.url !== 'string') return []
      const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(part.image_url.url)
      return match ? [{mediaType: match[1]!, raw: match[2]!}] : []
    }) : [])
}
